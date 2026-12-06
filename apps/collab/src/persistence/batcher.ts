export type RetryPolicy = {
  /** Delay before the first retry of a failed write; doubles on every further failure. */
  initialDelayMs: number;
  /** Upper bound of the retry delay. */
  maxDelayMs: number;
};

/**
 * Bounds what the buffer holds, checked before an item is pushed (`admit`). The buffer never drops
 * an item: one that does not fit is refused by the caller (backpressure), and the buffer stays
 * full until it has drained to half of both bounds.
 */
export type BufferLimit<T> = {
  /** Most items buffered. */
  items: number;
  /** Most bytes buffered, as measured by `sizeOf`. */
  bytes: number;
  sizeOf: (item: T) => number;
  /** Called when an item does not fit, and when the buffer has drained to half of both bounds. */
  onFullChange: (full: boolean) => void;
};

export type BatcherOptions<T> = {
  /** Persists one batch. A rejection keeps the batch buffered and retries it after a delay. */
  write: (items: T[]) => Promise<void>;
  /** Flush as soon as this many items are buffered; also the maximum size of one batch. */
  maxItems: number;
  /** Flush everything this long after the first item buffered since the last full flush. */
  intervalMs: number;
  retry: RetryPolicy;
  /** Called on every failed write, before waiting for the retry. */
  onWriteError: (error: unknown, details: { attempt: number; pending: number }) => void;
  /**
   * Reports a growing backlog (e.g. during a database outage): `onExceeded` is called once when
   * the buffer grows past `threshold`, and again only after it has drained back to it.
   */
  backlog?: { threshold: number; onExceeded: (pending: number) => void };
  limit?: BufferLimit<T>;
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Ordered write-behind buffer. Items are written in arrival order, one batch at a time, in batches
 * of at most `maxItems`. A failed batch is never dropped: it stays at the head of the buffer and
 * is retried with exponential backoff until it succeeds.
 */
export class Batcher<T> {
  readonly #options: BatcherOptions<T>;
  #buffer: T[] = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #draining: Promise<void> | undefined;
  #overBacklog = false;
  #bytes = 0;
  #full = false;

  constructor(options: BatcherOptions<T>) {
    if (options.maxItems < 1) throw new Error("maxItems must be at least 1");
    this.#options = options;
  }

  /** Number of items not yet persisted, including a batch being written. */
  get pending(): number {
    return this.#buffer.length;
  }

  /** Bytes not yet persisted, as measured by the limit's `sizeOf` (0 without a limit). */
  get bytes(): number {
    return this.#bytes;
  }

  /** An item did not fit and the buffer has not drained to half of its limit yet. */
  get full(): boolean {
    return this.#full;
  }

  /**
   * Whether an item of `size` bytes may be pushed now: the buffer is not full and the item fits
   * within both bounds. Otherwise the buffer turns full. An empty buffer admits any item, even one
   * larger than the limit, so no item is refused forever: the buffer then holds that item alone.
   */
  admit(size: number): boolean {
    const { limit } = this.#options;
    if (limit === undefined || this.#buffer.length === 0) return true;
    if (this.#full) return false;
    if (this.#buffer.length + 1 <= limit.items && this.#bytes + size <= limit.bytes) return true;
    this.#full = true;
    limit.onFullChange(true);
    return false;
  }

  /** Buffers an item; callers check `admit` first, except for items that must not be refused. */
  push(item: T): void {
    this.#buffer.push(item);
    this.#bytes += this.#options.limit?.sizeOf(item) ?? 0;
    this.#checkBacklog();
    this.#schedule();
    if (this.#buffer.length >= this.#options.maxItems) void this.#start(false);
  }

  /** Writes everything buffered so far (and anything pushed meanwhile); resolves once empty. */
  async flush(): Promise<void> {
    this.#clearTimer();
    while (this.#draining !== undefined || this.#buffer.length > 0) {
      await (this.#draining ?? this.#start(true));
    }
  }

  /** Stops the interval timer. Buffered items stay until the next `flush`. */
  dispose(): void {
    this.#clearTimer();
  }

  /** Size-triggered drains write full batches only; the remainder waits for the timer. */
  #start(all: boolean): Promise<void> {
    this.#draining ??= this.#drain(all).finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  #checkBacklog(): void {
    const { backlog } = this.#options;
    if (backlog === undefined) return;
    const over = this.#buffer.length > backlog.threshold;
    if (over && !this.#overBacklog) backlog.onExceeded(this.#buffer.length);
    this.#overBacklog = over;
  }

  #checkLimit(): void {
    const { limit } = this.#options;
    if (limit === undefined || !this.#full) return;
    if (this.#buffer.length > limit.items / 2 || this.#bytes > limit.bytes / 2) return;
    this.#full = false;
    limit.onFullChange(false);
  }

  #schedule(): void {
    this.#timer ??= setTimeout(() => {
      this.#timer = undefined;
      void this.flush();
    }, this.#options.intervalMs);
  }

  #clearTimer(): void {
    if (this.#timer === undefined) return;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  async #drain(all: boolean): Promise<void> {
    const { write, maxItems, retry, onWriteError } = this.#options;
    let attempt = 0;
    while (all ? this.#buffer.length > 0 : this.#buffer.length >= maxItems) {
      const batch = this.#buffer.slice(0, maxItems);
      try {
        await write(batch);
        this.#buffer.splice(0, batch.length);
        for (const item of batch) this.#bytes -= this.#options.limit?.sizeOf(item) ?? 0;
        this.#checkLimit();
        this.#checkBacklog();
        attempt = 0;
      } catch (error) {
        attempt += 1;
        onWriteError(error, { attempt, pending: this.#buffer.length });
        await sleep(Math.min(retry.initialDelayMs * 2 ** (attempt - 1), retry.maxDelayMs));
      }
    }
  }
}
