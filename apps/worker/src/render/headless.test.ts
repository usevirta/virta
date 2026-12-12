import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import { captureFrame, checkChromium } from "./headless";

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
