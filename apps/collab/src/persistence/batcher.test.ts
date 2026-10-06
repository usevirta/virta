import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Batcher } from "./batcher";

function setup(write: (items: number[]) => Promise<void> = () => Promise.resolve()) {
  const batches: number[][] = [];
  const errors: { attempt: number; pending: number }[] = [];
  const batcher = new Batcher<number>({
    write: async (items) => {
      await write(items);
      batches.push([...items]);
    },
    maxItems: 3,
    intervalMs: 2000,
    retry: { initialDelayMs: 100, maxDelayMs: 400 },
    onWriteError: (_error, details) => errors.push(details),
  });
  return { batcher, batches, errors };
}

describe("Batcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("flushes once the interval has passed since the first buffered item", async () => {
    const { batcher, batches } = setup();
    batcher.push(1);
    await vi.advanceTimersByTimeAsync(1000);
    batcher.push(2);
    await vi.advanceTimersByTimeAsync(999);
    expect(batches).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(batches).toEqual([[1, 2]]);
    expect(batcher.pending).toBe(0);
  });

  it("flushes as soon as maxItems are buffered, in order and in bounded batches", async () => {
    const { batcher, batches } = setup();
    batcher.push(1);
    batcher.push(2);
    expect(batches).toEqual([]);
    for (let i = 3; i <= 7; i++) batcher.push(i);
    await vi.advanceTimersByTimeAsync(0);
    // Size-triggered flushes write full batches only; the remainder waits for the timer.
    expect(batches).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
    expect(batcher.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(batches).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    expect(batcher.pending).toBe(0);
  });

  it("does not flush below maxItems before the interval", async () => {
    const { batcher, batches } = setup();
    batcher.push(1);
    batcher.push(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(batches).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(batches).toEqual([[1, 2]]);
  });

  it("writes everything on an explicit flush and cancels the timer", async () => {
    const { batcher, batches } = setup();
    batcher.push(1);
    batcher.push(2);
    await batcher.flush();
    expect(batches).toEqual([[1, 2]]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(batches).toEqual([[1, 2]]);
  });

  it("keeps a failed batch and retries it with exponential backoff", async () => {
    let failures = 3;
    const { batcher, batches, errors } = setup(() =>
      failures-- > 0 ? Promise.reject(new Error("db down")) : Promise.resolve(),
    );
    batcher.push(1);
    batcher.push(2);
    const flushed = batcher.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toEqual([{ attempt: 1, pending: 2 }]);
    batcher.push(3);
    batcher.push(4);
    await vi.advanceTimersByTimeAsync(100);
    expect(errors).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(199);
    expect(errors).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(errors).toEqual([
      { attempt: 1, pending: 2 },
      { attempt: 2, pending: 4 },
      { attempt: 3, pending: 4 },
    ]);
    await vi.advanceTimersByTimeAsync(400);
    await flushed;
    expect(batches).toEqual([[1, 2, 3], [4]]);
    expect(batcher.pending).toBe(0);
  });

  it("caps the retry delay", async () => {
    let failures = 6;
    const { batcher, batches } = setup(() =>
      failures-- > 0 ? Promise.reject(new Error("db down")) : Promise.resolve(),
    );
    batcher.push(1);
    const flushed = batcher.flush();
    // 100 + 200 + 400 + 400 + 400 + 400
    await vi.advanceTimersByTimeAsync(1899);
    expect(batches).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await flushed;
    expect(batches).toEqual([[1]]);
  });

  it("serializes concurrent flushes without writing an item twice", async () => {
    const { batcher, batches } = setup();
    batcher.push(1);
    batcher.push(2);
    await Promise.all([batcher.flush(), batcher.flush()]);
    expect(batches).toEqual([[1, 2]]);
  });

  it("warns once per backlog threshold crossing, not on every update", async () => {
    let down = true;
    const exceeded: number[] = [];
    const batcher = new Batcher<number>({
      write: () => (down ? Promise.reject(new Error("db down")) : Promise.resolve()),
      maxItems: 2,
      intervalMs: 2000,
      retry: { initialDelayMs: 100, maxDelayMs: 100 },
      onWriteError: () => undefined,
      backlog: { threshold: 4, onExceeded: (pending) => exceeded.push(pending) },
    });
    for (let i = 1; i <= 4; i++) batcher.push(i);
    expect(exceeded).toEqual([]);
    for (let i = 5; i <= 9; i++) batcher.push(i);
    expect(exceeded).toEqual([5]);

    // Draining back to the threshold re-arms the warning.
    down = false;
    const flushed = batcher.flush();
    await vi.advanceTimersByTimeAsync(100);
    await flushed;
    expect(batcher.pending).toBe(0);
    down = true;
    for (let i = 1; i <= 5; i++) batcher.push(i);
    expect(exceeded).toEqual([5, 5]);
    batcher.dispose();
  });
});
