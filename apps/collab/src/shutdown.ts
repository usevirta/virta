import type { LogEntry } from "./persistence";

export type ShutdownOptions = {
  /** Closes connections, flushes buffered updates and releases resources. */
  stop: () => Promise<void>;
  /** How long `stop` may take before the shutdown is abandoned. */
  timeoutMs: number;
  /** Unpersisted updates per document id, reported when the shutdown is abandoned. */
  pendingByDoc: () => Record<string, number>;
  log: (entry: LogEntry) => void;
};

/**
 * Runs a bounded graceful shutdown and resolves with the process exit code: 0 once `stop` has
 * finished, 1 when it is still running after `timeoutMs` (e.g. updates cannot be flushed because
 * the database is down). A rejection of `stop` is passed through.
 */
export async function shutdown(options: ShutdownOptions): Promise<0 | 1> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), options.timeoutMs);
  });
  try {
    const outcome = await Promise.race([options.stop().then(() => "stopped" as const), timedOut]);
    if (outcome === "stopped") return 0;
    const pending = options.pendingByDoc();
    options.log({
      level: "error",
      message: "Shutdown timed out, exiting with unpersisted document updates",
      timeoutMs: options.timeoutMs,
      unflushedUpdates: Object.values(pending).reduce((sum, count) => sum + count, 0),
      pendingByDoc: pending,
    });
    return 1;
  } finally {
    clearTimeout(timer);
  }
}
