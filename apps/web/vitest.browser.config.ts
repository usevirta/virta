/// <reference lib="dom" />
import { FRAME_SHELL_HTML, frameShellCsp, frameShellUrl } from "@virta/render/frame-shell";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";
import type { BrowserCommand } from "vitest/node";

/**
 * Requests to watched hosts, per browser context (a new one per run and browser instance),
 * answered locally so they never leave the machine.
 */
const watched = new WeakMap<object, Map<string, string[]>>();

/** Starts recording requests from any frame of the page to `host`, dropping earlier ones. */
const watchHost: BrowserCommand<[host: string]> = async ({ context }, host) => {
  let hosts = watched.get(context);
  if (!hosts) {
    hosts = new Map();
    watched.set(context, hosts);
  }
  const recorded = hosts.get(host);
  if (recorded) {
    recorded.length = 0;
    return;
  }
  const urls: string[] = [];
  hosts.set(host, urls);
  await context.route(
    (url) => url.host === host,
    (route) => {
      urls.push(route.request().url());
      return route.fulfill({ status: 200, contentType: "text/plain", body: "" });
    },
  );
};

const requestsTo: BrowserCommand<[host: string]> = ({ context }, host) => [
  ...(watched.get(context)?.get(host) ?? []),
];

/** Install after serveScripts so the shell has its own response policy on the same origin. */
const serveFrameShell: BrowserCommand<[]> = async ({ context }) => {
  const url = frameShellUrl(process.env.VITE_RENDER_ORIGIN_URL || "http://localhost:3105")!;
  await context.route(url, (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      headers: { "content-security-policy": frameShellCsp() },
      body: FRAME_SHELL_HTML,
    }),
  );
  return url;
};

/**
 * Answers requests to `host` like a render origin: the files of `files` by path, with the CORS
 * header that lets an opaque-origin frame check their integrity; 404 for any other path. A list
 * is answered in turn, its last entry for every later request (a manifest that changes).
 */
const serveScripts: BrowserCommand<
  [host: string, files: Record<string, string | string[]>]
> = async ({ context }, host, files) => {
  const served = new Map<string, number>();
  await context.route(
    (url) => url.host === host,
    (route) => {
      const path = new URL(route.request().url()).pathname;
      const file = files[path];
      if (file === undefined) return route.fulfill({ status: 404, body: "" });
      const count = served.get(path) ?? 0;
      served.set(path, count + 1);
      const body = typeof file === "string" ? file : (file[Math.min(count, file.length - 1)] ?? "");
      return route.fulfill({
        status: 200,
        contentType: path.endsWith(".json")
          ? "application/json; charset=utf-8"
          : "text/javascript; charset=utf-8",
        headers: { "access-control-allow-origin": "*" },
        body,
      });
    },
  );
};

/**
 * Answers requests for `path` on `host` with a binary file (an image on the render origin), open
 * to any origin like the render origin's assets. Other paths go to earlier handlers.
 */
const serveFile: BrowserCommand<
  [host: string, path: string, base64: string, contentType: string]
> = async ({ context }, host, path, base64, contentType) => {
  await context.route(
    (url) => url.host === host && url.pathname === path,
    (route) =>
      route.fulfill({
        status: 200,
        contentType,
        headers: {
          "access-control-allow-origin": "*",
          "cross-origin-resource-policy": "cross-origin",
        },
        body: Buffer.from(base64, "base64"),
      }),
  );
};

// The scriptless smart overlay has an opaque origin. Sample its actual layout from
// Playwright without giving the viewer access to its document.
const sampleSmartMotion: BrowserCommand<[]> = async ({ iframe }) =>
  iframe
    .frameLocator(".pv-smart")
    .locator('[data-vid="button01"]')
    .evaluate((element: Element) => {
      const animation = element.getAnimations()[0];
      const duration = animation?.effect?.getTiming().duration;
      if (!animation || typeof duration !== "number") return [];
      animation.pause();
      return [0, 0.5, 1].map((progress) => {
        animation.currentTime = duration * progress;
        return element.getBoundingClientRect().left;
      });
    });

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      name: "web-browser",
      include: ["src/**/*.browser.test.{ts,tsx}"],
      setupFiles: ["./src/test/browser-setup.ts"],
      // Frame tests run the real runtime bundle inside sandboxed frames.
      globalSetup: ["../../packages/runtime/src/test/bundle-setup.ts"],
      // Monaco's HTML and CSS completions read the model after their worker answers, without
      // checking it still exists: a test that closes the editor mid-suggestion trips it.
      onUnhandledError: (error) => !String(error.message).includes("TextModelPart is disposed"),
      // Shared CI runners are several times slower than a workstation: timing-bound browser
      // tests get longer polls and one retry there, so a slow frame load is not a failure.
      ...(process.env["CI"]
        ? { retry: 1, expect: { poll: { timeout: 5000 } }, testTimeout: 30_000 }
        : {}),
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: "chromium" }],
        commands: {
          watchHost,
          requestsTo,
          serveFrameShell,
          serveScripts,
          serveFile,
          sampleSmartMotion,
        },
      },
    },
  }),
);
