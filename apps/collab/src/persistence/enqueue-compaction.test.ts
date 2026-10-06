import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCompactionScheduler } from "./enqueue-compaction";

describe("compaction scheduler", () => {
  const enqueue = vi.fn<(docId: string) => Promise<void>>();
  const onError = vi.fn();
  const make = () =>
    createCompactionScheduler({ enqueue, everyUpdates: 5, activityMs: 1000, onError });

  beforeEach(() => {
    vi.useFakeTimers();
    enqueue.mockReset().mockResolvedValue(undefined);
    onError.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("requests a compaction once a document reaches the update threshold", () => {
    const scheduler = make();
    scheduler.recordPersisted("a", 3);
    expect(enqueue).not.toHaveBeenCalled();
    scheduler.recordPersisted("a", 2);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith("a");
    scheduler.dispose();
  });

  it("counts every document separately and restarts the count after a request", () => {
    const scheduler = make();
    scheduler.recordPersisted("a", 4);
    scheduler.recordPersisted("b", 4);
    expect(enqueue).not.toHaveBeenCalled();
    scheduler.recordPersisted("a", 5);
    expect(enqueue).toHaveBeenCalledTimes(1);
    scheduler.recordPersisted("a", 4);
    expect(enqueue).toHaveBeenCalledTimes(1);
    scheduler.dispose();
  });

  it("requests a compaction after the activity window, once", () => {
    const scheduler = make();
    scheduler.recordPersisted("a", 1);
    vi.advanceTimersByTime(999);
    expect(enqueue).not.toHaveBeenCalled();
    scheduler.recordPersisted("a", 1);
    vi.advanceTimersByTime(1);
    expect(enqueue).toHaveBeenCalledExactlyOnceWith("a");
    vi.advanceTimersByTime(10_000);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("does not request again by timer after the threshold already did", () => {
    const scheduler = make();
    scheduler.recordPersisted("a", 5);
    vi.advanceTimersByTime(5000);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it("reports a failed enqueue without throwing", async () => {
    const failure = new Error("redis down");
    enqueue.mockRejectedValue(failure);
    const scheduler = make();
    scheduler.recordPersisted("a", 5);
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith(failure, "a");
    scheduler.dispose();
  });

  it("drops pending timers on dispose", () => {
    const scheduler = make();
    scheduler.recordPersisted("a", 1);
    scheduler.dispose();
    vi.advanceTimersByTime(5000);
    expect(enqueue).not.toHaveBeenCalled();
  });
});
