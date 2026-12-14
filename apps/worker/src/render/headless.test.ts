import { EDITOR_CSP, editorCsp } from "@virta/render/csp";
import { FRAME_SHELL_HTML, frameShellCsp } from "@virta/render/frame-shell";
import { chromium, type Route } from "playwright";
import { expect, it, vi } from "vitest";
import { captureFrame, checkChromium, withFrame } from "./headless";
import * as downloads from "./public-fetch";

it.each([
  { allowFrames: false, disabled: false },
  { allowFrames: true, disabled: false },
  { allowFrames: true, disabled: true },
])(
  "restricts the host CSP and routes only nested requests ($allowFrames, disabled=$disabled)",
  async ({ allowFrames, disabled }) => {
    const host = "http://thumbnail.invalid/";
    const shell = host + "frame-shell";
    const routes = new Map<string, (route: Route) => Promise<void>>();
    const route = (url: string, handler: (route: Route) => Promise<void>) =>
      routes.set(url, handler);
    const page = {
      route,
      goto: vi.fn(),
      evaluate: vi.fn().mockResolvedValue({}),
      waitForFunction: vi.fn(),
    };
    const context = {
      route,
      routeWebSocket: vi.fn(),
      setDefaultTimeout: vi.fn(),
      newPage: () => page,
    };
    const launch = vi.spyOn(chromium, "launch").mockResolvedValue({
      newContext: () => context,
      close: vi.fn(),
    } as unknown as Awaited<ReturnType<typeof chromium.launch>>);
    const fetch = vi.spyOn(downloads, "publicFetch").mockResolvedValue({
      body: Buffer.from("child"),
      status: 200,
      headers: {},
    });
    vi.stubEnv("RENDER_EXTERNAL_FRAMES", disabled ? "false" : undefined);
    try {
      await withFrame(
        {
          allowFrames,
          html: "",
          width: 100,
          height: 100,
          autoHeight: false,
          snapshot: false,
          resources: new Set<string>(),
        },
        () => Promise.resolve(),
      );
      const fulfill = vi.fn();
      await routes.get(host)!({ fulfill } as unknown as Route);
      expect(fulfill).toHaveBeenCalledWith(
        expect.objectContaining({
          headers: { "content-security-policy": allowFrames ? editorCsp(shell) : EDITOR_CSP },
        }),
      );
      expect(routes.has(shell)).toBe(allowFrames);
      if (allowFrames) {
        await routes.get(shell)!({ fulfill } as unknown as Route);
        expect(fulfill).toHaveBeenCalledWith(
          expect.objectContaining({
            headers: { "content-security-policy": frameShellCsp() },
            body: FRAME_SHELL_HTML,
          }),
        );
      }

      const main = { parentFrame: () => null };
      const direct = { parentFrame: () => main };
      const nested = { parentFrame: () => direct };
      const abort = vi.fn().mockResolvedValue(undefined);
      const request = (
        frame: typeof direct | typeof nested,
        navigation: boolean,
        url = "https://frames.example/",
      ) =>
        routes.get("**/*")!({
          request: () => ({
            frame: () => frame,
            url: () => url,
            method: () => "GET",
            isNavigationRequest: () => navigation,
          }),
          abort,
          fulfill,
        } as unknown as Route);
      await request(direct, true);
      await request(direct, false);
      await request(nested, true, "http://frames.example/");
      expect(fetch).not.toHaveBeenCalled();
      await request(nested, true);
      await request(nested, false);
      expect(fetch).toHaveBeenCalledTimes(allowFrames && !disabled ? 2 : 0);
      expect(abort).toHaveBeenCalledTimes(allowFrames && !disabled ? 3 : 5);
    } finally {
      vi.unstubAllEnvs();
      launch.mockRestore();
      fetch.mockRestore();
    }
  },
);

it("probes sandboxed Chromium with an explicit environment and reports launch failure", async () => {
  const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("Sandbox unavailable"));
  try {
    await expect(checkChromium()).rejects.toThrow("Sandbox unavailable");
    const options = launch.mock.calls[0]?.[0];
    expect(options?.chromiumSandbox).toBe(true);
    expect(Object.keys(options?.env ?? {}).sort()).toEqual(["HOME", "LANG", "PATH"]);
    expect(options?.args).toContain("--disable-dev-shm-usage");
  } finally {
    launch.mockRestore();
  }
});

it("skips browser launch if capture preparation outlasted the export deadline", async () => {
  const launch = vi.spyOn(chromium, "launch").mockRejectedValue(new Error("Unexpected launch"));
  try {
    const input = {
      html: "",
      width: 100,
      height: 100,
      autoHeight: false,
      snapshot: false,
      resources: new Set<string>(),
    };
    await expect(captureFrame(input, AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(launch).not.toHaveBeenCalled();
  } finally {
    launch.mockRestore();
  }
});

it("skips expired launches and charges launch time against the same budget", async () => {
  vi.useFakeTimers();
  const close = vi.fn().mockResolvedValue(undefined);
  const launch = vi.spyOn(chromium, "launch").mockImplementation(() => {
    vi.advanceTimersByTime(75);
    return Promise.resolve({ close } as unknown as Awaited<ReturnType<typeof chromium.launch>>);
  });
  try {
    const input = {
      html: "",
      width: 1,
      height: 1,
      autoHeight: false,
      snapshot: true,
      resources: new Set<string>(),
    };
    const run = (budget: number) => withFrame(input, () => Promise.resolve(true), false, budget);
    await expect(run(0)).rejects.toThrow("timed out");
    expect(launch).not.toHaveBeenCalled();
    await expect(run(75)).rejects.toThrow("timed out");
    expect(launch).toHaveBeenCalledWith(expect.objectContaining({ timeout: 75 }));
    expect(close).toHaveBeenCalledOnce();
  } finally {
    launch.mockRestore();
    vi.useRealTimers();
  }
});
