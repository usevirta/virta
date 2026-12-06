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

  describe("limit", () => {
    /** Items are strings measured by their length; writes fail while `down`. */
    function limited(limit: { items: number; bytes: number }) {
      const state = { down: true, changes: [] as boolean[], batches: [] as string[][] };
      const batcher = new Batcher<string>({
        write: (items) => {
          if (state.down) return Promise.reject(new Error("db down"));
          state.batches.push([...items]);
          return Promise.resolve();
        },
        maxItems: 2,
        intervalMs: 2000,
        retry: { initialDelayMs: 100, maxDelayMs: 100 },
        onWriteError: () => undefined,
        limit: {
          ...limit,
          sizeOf: (item) => item.length,
          onFullChange: (f) => state.changes.push(f),
        },
      });
      return { batcher, state };
    }

    /** Pushes an item if the batcher admits it. */
    function offer(batcher: Batcher<string>, item: string): boolean {
      if (!batcher.admit(item.length)) return false;
      batcher.push(item);
      return true;
    }

    it("refuses the item that would pass the item limit and admits again once drained to half", async () => {
      const { batcher, state } = limited({ items: 4, bytes: 1000 });
      for (const item of ["a", "b", "c", "d"]) expect(offer(batcher, item)).toBe(true);
      expect(batcher.full).toBe(false);
      expect(offer(batcher, "e")).toBe(false);
      expect(batcher.full).toBe(true);
      expect(state.changes).toEqual([true]);
      expect(batcher.pending).toBe(4);

      // Nothing is dropped while the writes fail, and nothing more is admitted.
      await vi.advanceTimersByTimeAsync(1000);
      expect(batcher.pending).toBe(4);
      expect(offer(batcher, "f")).toBe(false);
      expect(state.changes).toEqual([true]);

      state.down = false;
      await vi.advanceTimersByTimeAsync(100);
      await batcher.flush();
      expect(state.batches.flat()).toEqual(["a", "b", "c", "d"]);
      expect(state.changes).toEqual([true, false]);
      expect(batcher.full).toBe(false);
      expect(batcher.bytes).toBe(0);
      expect(offer(batcher, "e")).toBe(true);
      batcher.dispose();
    });

    it("refuses an item whose bytes would pass the limit, never holding more", async () => {
      const { batcher, state } = limited({ items: 100, bytes: 10 });
      expect(offer(batcher, "aaaa")).toBe(true);
      expect(offer(batcher, "bbbb")).toBe(true);
      // 8 + 3 > 10: refused before it is buffered.
      expect(offer(batcher, "ccc")).toBe(false);
      expect(batcher.bytes).toBe(8);
      expect(state.changes).toEqual([true]);
      // Full: even an item that would fit waits until the buffer has drained to half.
      expect(offer(batcher, "d")).toBe(false);

      state.down = false;
      await vi.advanceTimersByTimeAsync(100);
      expect(state.batches).toEqual([["aaaa", "bbbb"]]);
      expect(batcher.bytes).toBe(0);
      expect(state.changes).toEqual([true, false]);
      expect(offer(batcher, "ccc")).toBe(true);
      expect(batcher.bytes).toBe(3);
      batcher.dispose();
    });

    it("admits an item larger than the limit into an empty buffer only, and holds it alone", async () => {
      const { batcher, state } = limited({ items: 100, bytes: 10 });
      expect(offer(batcher, "a")).toBe(true);
      expect(offer(batcher, "x".repeat(25))).toBe(false);
      expect(state.changes).toEqual([true]);

      state.down = false;
      await vi.advanceTimersByTimeAsync(100);
      await batcher.flush();
      expect(state.changes).toEqual([true, false]);
      state.down = true;
      // Refusing it in an empty buffer would refuse it forever.
      expect(offer(batcher, "x".repeat(25))).toBe(true);
      expect(batcher.bytes).toBe(25);
      expect(offer(batcher, "b")).toBe(false);
      expect(batcher.pending).toBe(1);

      state.down = false;
      await vi.advanceTimersByTimeAsync(100);
      await batcher.flush();
      expect(state.batches.flat()).toEqual(["a", "x".repeat(25)]);
      expect(state.changes).toEqual([true, false, true, false]);
    });

    it("admits everything and counts no bytes without a limit", () => {
      const { batcher } = setup();
      batcher.push(1);
      expect(batcher.admit(1_000_000)).toBe(true);
      expect(batcher.full).toBe(false);
      expect(batcher.bytes).toBe(0);
      batcher.dispose();
    });
  });
});
