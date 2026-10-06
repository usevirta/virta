import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shutdown } from "./shutdown";
import type { LogEntry } from "./persistence";

describe("shutdown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("exits with 0 once the graceful stop has finished in time", async () => {
    const logs: LogEntry[] = [];
    const result = shutdown({
      stop: () => new Promise<void>((resolve) => setTimeout(resolve, 9_999)),
      timeoutMs: 10_000,
      pendingByDoc: () => ({}),
      log: (entry) => logs.push(entry),
    });
    await vi.advanceTimersByTimeAsync(9_999);
    await expect(result).resolves.toBe(0);
    expect(logs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up after the timeout and logs the unflushed updates per document", async () => {
    const logs: LogEntry[] = [];
    let settled = false;
    const result = shutdown({
      // A flush that keeps retrying while the database is down never resolves.
      stop: () => new Promise<void>(() => undefined),
      timeoutMs: 10_000,
      pendingByDoc: () => ({ "doc-a": 3, "doc-b": 120 }),
      log: (entry) => logs.push(entry),
    }).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(1);
    expect(logs).toEqual([
      {
        level: "error",
        message: "Shutdown timed out, exiting with unpersisted document updates",
        timeoutMs: 10_000,
        unflushedUpdates: 123,
        pendingByDoc: { "doc-a": 3, "doc-b": 120 },
      },
    ]);
  });

  it("passes a failed stop through", async () => {
    const result = shutdown({
      stop: () => Promise.reject(new Error("close failed")),
      timeoutMs: 10_000,
      pendingByDoc: () => ({}),
      log: () => undefined,
    });
    await expect(result).rejects.toThrow("close failed");
    expect(vi.getTimerCount()).toBe(0);
  });
});
