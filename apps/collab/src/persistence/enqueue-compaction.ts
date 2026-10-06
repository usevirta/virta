import {
  COMPACT_DOC_JOB_OPTIONS,
  QUEUE_NAMES,
  compactDocJobId,
  type CompactDocPayload,
} from "@virta/schema/queues";
import { Queue, type ConnectionOptions } from "bullmq";

export type CompactionQueue = {
  /** Requests a compaction; a no-op while one for the same document is waiting or running. */
  enqueue(docId: string): Promise<void>;
  close(): Promise<void>;
};

export function createCompactionQueue(connection: ConnectionOptions): CompactionQueue {
  const queue = new Queue<CompactDocPayload>(QUEUE_NAMES.compactDoc, { connection });
  // A Redis outage must not crash the collab server; failed adds are reported by the caller.
  queue.on("error", () => undefined);
  return {
    async enqueue(docId) {
      await queue.add(
        "compact",
        { docId },
        { ...COMPACT_DOC_JOB_OPTIONS, jobId: compactDocJobId(docId) },
      );
    },
    close: () => queue.close(),
  };
}

export type CompactionSchedulerOptions = {
  enqueue: (docId: string) => Promise<void>;
  /** Request a compaction once a document has this many persisted updates since the last one. */
  everyUpdates: number;
  /** ... or this long after the first persisted update since the last request. */
  activityMs: number;
  onError: (error: unknown, docId: string) => void;
};

export type CompactionScheduler = {
  /** Reports updates that were written to Postgres, so the job sees them. */
  recordPersisted(docId: string, count: number): void;
  /** Cancels every pending timer; counters are dropped. */
  dispose(): void;
};

type DocActivity = { updates: number; timer: ReturnType<typeof setTimeout> };

/**
 * Decides when a document is due for compaction: every `everyUpdates` updates, or `activityMs`
 * after the first update that no compaction request covers yet. Counters are per document and
 * survive the document being unloaded, so many short sessions still add up. Requests are
 * deduplicated by the queue (one job id per document), so a second server asking is harmless.
 */
export function createCompactionScheduler(
  options: CompactionSchedulerOptions,
): CompactionScheduler {
  const activity = new Map<string, DocActivity>();

  const request = (docId: string) => {
    const entry = activity.get(docId);
    if (entry) clearTimeout(entry.timer);
    activity.delete(docId);
    options.enqueue(docId).catch((error: unknown) => {
      options.onError(error, docId);
    });
  };

  return {
    recordPersisted(docId, count) {
      if (count <= 0) return;
      let entry = activity.get(docId);
      if (!entry) {
        const timer = setTimeout(() => {
          request(docId);
        }, options.activityMs);
        timer.unref();
        entry = { updates: 0, timer };
        activity.set(docId, entry);
      }
      entry.updates += count;
      if (entry.updates >= options.everyUpdates) request(docId);
    },
    dispose() {
      for (const entry of activity.values()) clearTimeout(entry.timer);
      activity.clear();
    },
  };
}
