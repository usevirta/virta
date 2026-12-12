import {
  QUEUE_NAMES,
  assetJobPayloadSchema,
  compactDocPayloadSchema,
  type AssetJobPayload,
  type CompactDocPayload,
} from "@virta/schema/queues";
import { Worker, type ConnectionOptions } from "bullmq";
import { compactDoc, type CompactionStore } from "./jobs/compact-doc";

export type LogEntry = { level: "info" | "warn" | "error"; message: string } & Record<
  string,
  unknown
>;

/** Writes a structured log entry as one JSON line on stderr. */
export function writeLog(entry: LogEntry): void {
  const { level, message, ...rest } = entry;
  process.stderr.write(
    `${JSON.stringify(
      { level, time: new Date().toISOString(), message, ...rest },
      (_key, value: unknown) =>
        // Update ids are bigint; JSON.stringify would throw and fail an already finished job.
        typeof value === "bigint" ? value.toString() : value,
    )}\n`,
  );
}

export type CompactDocWorkerOptions = {
  /** BullMQ blocks on this connection, so it must not be shared with a producer. */
  connection: ConnectionOptions;
  /** Handles one validated payload; defaults to compacting through `store`. */
  handle?: (payload: CompactDocPayload) => Promise<unknown>;
  store?: CompactionStore;
  concurrency: number;
  log?: (entry: LogEntry) => void;
};

/** Consumer of the compaction queue. A payload that fails validation fails the job. */
export function createCompactDocWorker(options: CompactDocWorkerOptions): Worker {
  const log = options.log ?? writeLog;
  const { store } = options;
  const handle =
    options.handle ??
    (store ? (payload: CompactDocPayload) => compactDoc(store, payload.docId) : undefined);
  if (!handle) throw new Error("createCompactDocWorker needs a handler or a store");

  const worker = new Worker(
    QUEUE_NAMES.compactDoc,
    async (job) => {
      const payload = compactDocPayloadSchema.parse(job.data);
      const result = await handle(payload);
      log({ level: "info", message: "Compaction finished", docId: payload.docId, result });
      return null;
    },
    { connection: options.connection, concurrency: options.concurrency },
  );
  worker.on("failed", (job, error) => {
    log({
      level: "error",
      message: "Compaction failed",
      jobId: job?.id,
      attemptsMade: job?.attemptsMade,
      error: error.message,
    });
  });
  worker.on("error", (error) => {
    log({ level: "warn", message: "Worker error", error: error.message });
  });
  return worker;
}

export type AssetQueueName = typeof QUEUE_NAMES.assetSanitizeSvg | typeof QUEUE_NAMES.assetVariants;

export type AssetWorkerOptions = {
  queue: AssetQueueName;
  /** BullMQ blocks on this connection, so it must not be shared with a producer. */
  connection: ConnectionOptions;
  /**
   * Handles one validated payload. Delivery is at least once (the API dispatches through an
   * outbox), so handlers must be idempotent.
   */
  handle: (payload: AssetJobPayload) => Promise<unknown>;
  concurrency: number;
  log?: (entry: LogEntry) => void;
};

/** Consumer of an asset post-processing queue. A payload that fails validation fails the job. */
export function createAssetWorker(options: AssetWorkerOptions): Worker {
  const log = options.log ?? writeLog;
  const worker = new Worker(
    options.queue,
    async (job) => {
      const payload = assetJobPayloadSchema.parse(job.data);
      const result = await options.handle(payload);
      log({
        level: "info",
        message: "Asset job finished",
        queue: options.queue,
        ...payload,
        result,
      });
      return null;
    },
    { connection: options.connection, concurrency: options.concurrency },
  );
  worker.on("failed", (job, error) => {
    log({
      level: "error",
      message: "Asset job failed",
      queue: options.queue,
      jobId: job?.id,
      attemptsMade: job?.attemptsMade,
      error: error.message,
    });
  });
  worker.on("error", (error) => {
    log({ level: "warn", message: "Worker error", queue: options.queue, error: error.message });
  });
  return worker;
}

/**
 * Stops taking jobs and waits for the active ones. After `timeoutMs` the wait is abandoned and
 * the worker is closed forcibly; BullMQ then retries the interrupted jobs as stalled.
 * Resolves to true when every active job finished in time.
 */
export async function stopWorker(worker: Worker, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const drained = worker.close().then(() => true as const);
  try {
    const completed = await Promise.race([drained, timedOut]);
    // Forced close still waits for the handler's promise, so it is not awaited: the caller is
    // about to exit and the interrupted job is retried by BullMQ.
    if (!completed) worker.close(true).catch(() => undefined);
    return completed;
  } finally {
    clearTimeout(timer);
  }
}
