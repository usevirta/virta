import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { captureFrame, checkChromium, withFrame } from "./headless";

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
