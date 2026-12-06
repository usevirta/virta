import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CAPTURE_LIMITS,
  CAPTURE_MAX_WAIT_MS,
  CAPTURE_QUIET_MS,
  createCapture,
  createLimiter,
  fetchImage,
} from "./capture";

describe("createLimiter", () => {
  it("runs at most the given number of tasks at once", async () => {
    const limit = createLimiter(2);
    let running = 0;
    let peak = 0;
    const release: (() => void)[] = [];
    const task = () =>
      limit(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise<void>((resolve) => release.push(resolve));
        running -= 1;
      });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
    const all = Promise.all(Array.from({ length: 6 }, task));
    await tick();
    expect(running).toBe(2);
    while (release.length > 0) {
      release.shift()?.();
      await tick();
    }
    await all;
    expect(peak).toBe(2);
  });
});

describe("fetchImage", () => {
  const ok = (bytes: number, headers: Record<string, string> = {}) =>
    new Response(new Uint8Array(bytes), { headers });
  /** A fetch answering every request with `respond()`. */
  const fetching = (respond: () => Response) =>
    vi.fn<typeof fetch>(() => Promise.resolve(respond()));

  it("fetches without credentials and passes the abort signal", async () => {
    const fetcher = fetching(() => ok(10));
    const signal = new AbortController().signal;
    const blob = await fetchImage(fetcher, "https://r/a.png", 100, signal);
    expect(blob?.size).toBe(10);
    expect(fetcher).toHaveBeenCalledWith("https://r/a.png", { credentials: "omit", signal });
  });

  it("rejects images over the byte limit, declared or actual", async () => {
    const signal = new AbortController().signal;
    const declared = fetching(() => ok(10, { "content-length": "1000" }));
    expect(await fetchImage(declared, "u", 100, signal)).toBeNull();
    const actual = fetching(() => ok(101));
    expect(await fetchImage(actual, "u", 100, signal)).toBeNull();
  });

  it("stops reading an undeclared body once it passes the byte limit", async () => {
    let pulled = 0;
    let cancelled = false;
    // Endless, without a content length.
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 16;
        controller.enqueue(new Uint8Array(16));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetcher = fetching(() => new Response(endless));
    const result = await Promise.race([
      fetchImage(fetcher, "u", 100, new AbortController().signal),
      new Promise((resolve) => setTimeout(() => resolve("still reading"), 1000)),
    ]);
    expect(result).toBeNull();
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(100 + 3 * 16);
  });

  it("gives up when aborted, even if the body never arrives", async () => {
    const controller = new AbortController();
    const stalled = new Response(new ReadableStream({ start: () => undefined }));
    const fetcher = fetching(() => stalled);
    const result = fetchImage(fetcher, "u", 100, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect(await result).toBeNull();
  });

  it("treats failures as no image", async () => {
    const signal = new AbortController().signal;
    const failing = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("network")));
    expect(await fetchImage(failing, "u", 100, signal)).toBeNull();
    const missing = fetching(() => new Response(null, { status: 404 }));
    expect(await fetchImage(missing, "u", 100, signal)).toBeNull();
  });
});

describe("createCapture", () => {
  function setup() {
    vi.useFakeTimers();
    const win = {
      document: { readyState: "complete" },
      fetch: () => Promise.reject(new Error("unused")),
      setTimeout: (callback: () => void, ms: number) => setTimeout(callback, ms),
      clearTimeout: (handle: number) => {
        clearTimeout(handle);
      },
    } as unknown as Window;
    const post = vi.fn();
    const runs: { signal: AbortSignal; finish: (image: string | null) => void }[] = [];
    const capture = vi.fn(
      (_win: Window, _fetch: typeof fetch, signal: AbortSignal) =>
        new Promise<string | null>((resolve) => runs.push({ signal, finish: resolve })),
    );
    return { capture: createCapture(win, post, CAPTURE_LIMITS, capture), post, runs };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps one capture in flight and answers only the latest request after it", async () => {
    const { capture, post, runs } = setup();
    capture.request(1);
    await vi.advanceTimersByTimeAsync(CAPTURE_QUIET_MS);
    expect(runs).toHaveLength(1);
    // Requests arriving meanwhile wait for the running capture, however long they wait.
    capture.request(2);
    capture.request(3);
    await vi.advanceTimersByTimeAsync(CAPTURE_MAX_WAIT_MS);
    expect(runs).toHaveLength(1);
    runs[0]?.finish("image-1");
    await vi.advanceTimersByTimeAsync(0);
    expect(post).toHaveBeenLastCalledWith({ type: "thumbnail", seq: 1, image: "image-1" });
    await vi.advanceTimersByTimeAsync(CAPTURE_QUIET_MS);
    expect(runs).toHaveLength(2);
    runs[1]?.finish("image-3");
    await vi.advanceTimersByTimeAsync(0);
    expect(post).toHaveBeenLastCalledWith({ type: "thumbnail", seq: 3, image: "image-3" });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("aborts a capture running past its time limit and sends nothing", async () => {
    const { capture, post, runs } = setup();
    capture.request(1);
    await vi.advanceTimersByTimeAsync(CAPTURE_QUIET_MS);
    expect(runs[0]?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(CAPTURE_LIMITS.timeoutMs);
    expect(runs[0]?.signal.aborted).toBe(true);
    runs[0]?.finish(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(post).not.toHaveBeenCalled();
  });
});
