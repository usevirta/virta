export type RetryPolicy = {
  /** Delay before the first retry of a failed write; doubles on every further failure. */
  initialDelayMs: number;
  /** Upper bound of the retry delay. */
  maxDelayMs: number;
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

  constructor(options: BatcherOptions<T>) {
    if (options.maxItems < 1) throw new Error("maxItems must be at least 1");
    this.#options = options;
  }

  /** Number of items not yet persisted, including a batch being written. */
  get pending(): number {
    return this.#buffer.length;
  }

  push(item: T): void {
    this.#buffer.push(item);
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
