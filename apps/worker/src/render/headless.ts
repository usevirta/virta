import { editorCsp } from "@virta/render/csp";
import {
  FRAME_SHELL_HTML,
  frameShellCsp,
  frameShellUrl,
  SHELL_CHANNEL,
  SHELL_DOCUMENT,
  SHELL_READY,
} from "@virta/render/frame-shell";
import { chromium, type Page } from "playwright";
import { renderExternalFrames } from "../config";
import { publicFetch, RenderBudget } from "./public-fetch";

export type CaptureInput = {
  html: string;
  width: number;
  height: number;
  autoHeight: boolean;
  snapshot: boolean;
  allowFrames?: boolean;
  resources: ReadonlySet<string>;
};

export function viewportDimension(value: number): number {
  return Math.max(1, Math.min(4096, Math.round(value)));
}

function launchBrowser(timeout = 10_000) {
  return chromium.launch({
    env: {
      HOME: process.env["HOME"] ?? "/tmp",
      PATH: "/usr/local/bin:/usr/bin:/bin",
      LANG: "C.UTF-8",
    },
    chromiumSandbox: true,
    executablePath: process.env["CHROMIUM_EXECUTABLE_PATH"],
    timeout,
    proxy: { server: "http://127.0.0.1:9", bypass: "<-loopback>" },
    args: [
      "--disable-dev-shm-usage",
      // Full Chromium isolates sandboxed iframes in their own process, where Playwright misses
      // their subresource requests and the runtime script is never routed.
      "--disable-features=IsolateSandboxedIframes",
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });
}

export async function checkChromium() {
  const browser = await launchBrowser();
  try {
    await browser.newPage();
  } finally {
    await browser.close();
  }
}

/** The browser has no direct network route. All network access goes through the host. */
export function captureFrame(input: CaptureInput, signal?: AbortSignal) {
  return withFrame(
    input,
    async (page, error) => ({
      png: await page.screenshot({ type: "png", timeout: 5000 }),
      error,
    }),
    false,
    25_000,
    signal,
  );
}

export async function withFrame<T>(
  input: CaptureInput,
  read: (
    page: Page,
    error: string | null,
    state: { actionIndex?: string; repairs?: string },
  ) => Promise<T>,
  staticBoard = false,
  timeoutMs = 25_000,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (timeoutMs <= 0) throw new Error("Render timed out");
  const expiresAt = Date.now() + Math.min(25_000, timeoutMs);
  const browser = await launchBrowser(Math.min(10_000, timeoutMs));
  const downloads = new AbortController();
  const close = () => {
    downloads.abort();
    void browser.close().catch(() => undefined);
  };
  signal?.addEventListener("abort", close, { once: true });
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    close();
  }, expiresAt - Date.now());
  try {
    signal?.throwIfAborted();
    if (Date.now() >= expiresAt) throw new Error("Render timed out");
    const context = await browser.newContext({
      viewport: { width: viewportDimension(input.width), height: viewportDimension(input.height) },
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    context.setDefaultTimeout(12_000);
    await context.routeWebSocket("**/*", (socket) => socket.close());
    // Give native init messages a stable, serializable parent origin. No server is involved.
    const host = "http://thumbnail.invalid/";
    const shellUrl = input.allowFrames === true && !staticBoard ? frameShellUrl(host) : null;
    const external =
      shellUrl !== null && renderExternalFrames.parse(process.env["RENDER_EXTERNAL_FRAMES"]);
    const budget = new RenderBudget();
    await context.route("**/*", async (route) => {
      const req = route.request();
      try {
        if (!budget.takeRequest() || req.method() !== "GET") return await route.abort();
        const signal = AbortSignal.any([downloads.signal, AbortSignal.timeout(6000)]);
        if (!input.resources.has(req.url())) {
          // The host and its direct child must never use the public fetcher. Only requests
          // from descendants of the page, including their own navigations, qualify.
          if (
            !external ||
            !req.url().startsWith("https://") ||
            !req.frame().parentFrame()?.parentFrame()
          )
            return await route.abort();
          return await route.fulfill(await publicFetch(req.url(), budget, signal));
        }
        if (req.isNavigationRequest()) return await route.abort();
        const response = await fetch(req.url(), {
          redirect: "error",
          signal,
        });
        if (!response.ok || !response.body) throw new Error("Render resource unavailable");
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!budget.takeBytes(value.byteLength)) {
            await reader.cancel();
            throw new Error("Thumbnail resource budget exceeded");
          }
          chunks.push(value);
        }
        await route.fulfill({
          body: Buffer.concat(chunks),
          headers: {
            "access-control-allow-origin": "*",
            "content-type": response.headers.get("content-type") ?? "application/octet-stream",
          },
        });
      } catch {
        await route.abort().catch(() => undefined);
      }
    });
    const page = await context.newPage();
    if (shellUrl) {
      await page.route(
        shellUrl,
        (route) =>
          route.fulfill({
            contentType: "text/html",
            headers: { "content-security-policy": frameShellCsp() },
            body: FRAME_SHELL_HTML,
          }),
        { times: 1 },
      );
    }
    await page.route(
      host,
      (route) =>
        route.fulfill({
          contentType: "text/html",
          headers: { "content-security-policy": editorCsp(shellUrl) },
          body: "<!doctype html><body></body>",
        }),
      { times: 1 },
    );
    await page.goto(host);
    await page.evaluate(
      ({ html, snapshot, staticBoard, shellUrl, channel, ready, write }) => {
        document.body.style.margin = "0";
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", staticBoard ? "" : "allow-scripts");
        frame.style.cssText = "border:0;width:100vw;height:100vh;display:block";
        const state = document.documentElement.dataset;
        let pending = shellUrl !== null;
        if (!snapshot) state.snapshot = "ready";
        window.addEventListener("message", (event: MessageEvent) => {
          if (event.source !== frame.contentWindow) return;
          const message = event.data as {
            channel?: string;
            v?: number;
            type?: string;
            frameId?: string | null;
            height?: number;
            size?: { height?: number };
            reason?: string;
            actionIndex?: number;
            repairs?: unknown;
          };
          if (pending) {
            if (message?.channel === channel && message.type === ready) {
              pending = false;
              frame.contentWindow?.postMessage({ channel, type: write, html }, "*");
            }
            return;
          }
          if (!message || message.channel !== "virta" || message.v !== 1) return;
          if (message.type === "ready" && message.frameId === null) {
            state.ready = "true";
            frame.contentWindow?.postMessage(
              { channel: "virta", v: 1, type: "init", frameId: "preview" },
              "*",
            );
          }
          if (message.frameId !== "preview") return;
          if (message.type === "snapshotReady" || message.type === "snapshotError") {
            if (state.snapshot) return;
            if (Array.isArray(message.repairs) && message.repairs.length <= 1000) {
              state.repairs = JSON.stringify(
                message.repairs.map((item: unknown) => {
                  if (!item || typeof item !== "object") return null;
                  const { actionIndex, proposedVid } = item as Record<string, unknown>;
                  if (
                    typeof actionIndex !== "number" ||
                    typeof proposedVid !== "string" ||
                    proposedVid.length > 64
                  )
                    return null;
                  return { actionIndex, proposedVid };
                }),
              );
            }
          }
          if (message.type === "size" || message.type === "snapshotReady") {
            const height = message.type === "size" ? message.height : message.size?.height;
            if (typeof height === "number" && Number.isFinite(height))
              state.height = String(height);
            if (message.type === "snapshotReady") state.snapshot = "ready";
          }
          if (message.type === "snapshotError") {
            state.snapshot = "error";
            if (Number.isSafeInteger(message.actionIndex) && message.actionIndex! >= 0)
              state.actionIndex = String(message.actionIndex);
            state.error =
              typeof message.reason === "string" ? message.reason.slice(0, 200) : "snapshot_error";
          }
        });
        frame.addEventListener("load", () => {
          if (pending) return;
          state.loaded = "true";
          if (staticBoard) state.ready = "true";
        });
        if (shellUrl) frame.src = shellUrl;
        else frame.srcdoc = html;
        document.body.append(frame);
      },
      {
        html: input.html,
        snapshot: input.snapshot,
        staticBoard,
        shellUrl,
        channel: SHELL_CHANNEL,
        ready: SHELL_READY,
        write: SHELL_DOCUMENT,
      },
    );
    try {
      await page.waitForFunction((autoHeight) => {
        const { ready, loaded, height } = document.documentElement.dataset;
        return !!ready && !!loaded && (!autoHeight || !!height);
      }, input.autoHeight);
    } catch (error) {
      if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
      const signals = await page
        .evaluate(() => {
          const { ready, loaded, height, snapshot } = document.documentElement.dataset;
          return { ready: !!ready, loaded: !!loaded, measured: !!height, snapshot };
        })
        .catch(() => null);
      throw new Error(`Thumbnail runtime timed out: ${JSON.stringify(signals)}`, { cause: error });
    }
    if (input.snapshot) {
      await page
        .waitForFunction(() => !!document.documentElement.dataset.snapshot, undefined, {
          timeout: 8000,
        })
        .catch((error: unknown) => {
          if (!(error instanceof Error && error.name === "TimeoutError")) throw error;
        });
    }
    const result = await page.evaluate(() => ({ ...document.documentElement.dataset }));
    if (input.autoHeight)
      await page.setViewportSize({
        width: viewportDimension(input.width),
        height: viewportDimension(Number(result.height)),
      });
    return await read(page, result.error ?? (result.snapshot ? null : "snapshot_timeout"), result);
  } catch (error) {
    if (timedOut) throw new Error("Render timed out", { cause: error });
    throw error;
  } finally {
    signal?.removeEventListener("abort", close);
    downloads.abort();
    clearTimeout(deadline);
    await browser.close();
  }
}
