import { z } from "zod";

/**
 * Queue definitions shared by the producers (api, collab) and the consumer (worker). This module
 * holds names and payload schemas only, so it carries no Node-only dependency (BullMQ lives in
 * the apps).
 */
export const QUEUE_NAMES = {
  compactDoc: "compact-doc",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const compactDocPayloadSchema = z.object({ docId: z.uuid() });

export type CompactDocPayload = z.infer<typeof compactDocPayloadSchema>;

/** Payload type per queue. */
export type QueuePayloads = {
  [QUEUE_NAMES.compactDoc]: CompactDocPayload;
};

/**
 * Job id of a compaction: one per document, so enqueuing while one is waiting or running is a
 * no-op. Producers must add the job with `removeOnComplete` and `removeOnFail`, otherwise a
 * finished job would block later compactions of the same document.
 */
export function compactDocJobId(docId: string): string {
  return `compact-doc_${docId}`;
}

/**
 * Options every producer must use when adding a compaction job. Finished jobs are removed so the
 * per-document job id is free again, and a failed run is retried a few times with backoff.
 */
export const COMPACT_DOC_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: true,
  attempts: 3,
  backoff: { type: "exponential", delay: 1000 },
} as const;
