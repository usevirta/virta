import { z } from "zod";
import { BoardId, PageId, StartId, NodeId } from "../doc/ids";
import type { RenderJob } from "./render";
export * from "./render";

/**
 * Queue definitions shared by the producers (api, collab) and the consumer (worker). This module
 * holds names and payload schemas only, so it carries no Node-only dependency (BullMQ lives in
 * the apps).
 */
export const QUEUE_NAMES = {
  export: "export",
  render: "render",
  gitImportBuild: "git-import-build",
  frameThumbnail: "frame-thumbnail",
  sweepExports: "sweep-exports",
  sweepThumbnails: "sweep-thumbnails",
  compactDoc: "compact-doc",
  thinVersions: "thin-versions",
  assetVariants: "asset-variants",
  assetSanitizeSvg: "asset-sanitize-svg",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

export const compactDocPayloadSchema = z.object({ docId: z.uuid() });

export type CompactDocPayload = z.infer<typeof compactDocPayloadSchema>;

/**
 * Post-processing of a confirmed asset (09 · Types): one job per asset and queue. Delivery is at
 * least once (the API dispatches through an outbox), so consumers must be idempotent.
 */
export const assetJobPayloadSchema = z.object({ assetId: z.uuid() });

export type AssetJobPayload = z.infer<typeof assetJobPayloadSchema>;

/** Payload type per queue. */
export type QueuePayloads = {
  [QUEUE_NAMES.export]: ExportJobPayload;
  [QUEUE_NAMES.render]: RenderJob;
  [QUEUE_NAMES.gitImportBuild]: GitBuildPayload;
  [QUEUE_NAMES.sweepExports]: Record<string, never>;
  [QUEUE_NAMES.sweepThumbnails]: Record<string, never>;
  [QUEUE_NAMES.thinVersions]: Record<string, never>;
  [QUEUE_NAMES.frameThumbnail]: FrameThumbnailPayload;
  [QUEUE_NAMES.compactDoc]: CompactDocPayload;
  [QUEUE_NAMES.assetVariants]: AssetJobPayload;
  [QUEUE_NAMES.assetSanitizeSvg]: AssetJobPayload;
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

/** Job id of an asset post-processing job: adding the same one twice is a no-op. */
export function assetJobId(
  queue: typeof QUEUE_NAMES.assetVariants | typeof QUEUE_NAMES.assetSanitizeSvg,
  assetId: string,
): string {
  return `${queue}_${assetId}`;
}

/**
 * Options every producer must use when adding an asset job. Completed jobs are removed; failed
 * ones are kept for inspection, after a few retries with backoff.
 */
export const ASSET_JOB_OPTIONS = {
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 60 * 60 },
  attempts: 5,
  backoff: { type: "exponential", delay: 2000 },
} as const;

export const frameThumbnailPayload = z.object({ rootDocId: z.uuid(), frameId: NodeId });
export type FrameThumbnailPayload = z.infer<typeof frameThumbnailPayload>;

export function thumbnailJobOptions({ rootDocId, frameId }: FrameThumbnailPayload) {
  return {
    ...COMPACT_DOC_JOB_OPTIONS,
    // Keep the first deadline fixed under continuous edits. The job reads persisted state.
    delay: 2500,
    deduplication: { id: rootDocId + "_" + frameId, replace: false, keepLastIfActive: true },
  };
}

export function thumbnailCoolingDown(
  row: { failedAt: Date | null; failureCount: number; renderError?: string | null } | undefined,
  now = Date.now(),
) {
  if (!row?.failedAt || !row.failureCount) return false;
  const delay =
    row.renderError === "snapshot_timeout" && row.failureCount >= 3
      ? 3_600_000
      : Math.min(3_600_000, 30_000 * 2 ** (row.failureCount - 1));
  return now < row.failedAt.getTime() + delay;
}

export const gitBuildPayload = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  actorId: z.uuid(),
  actorKind: z.enum(["user", "agent"]).optional(),
});
export type GitBuildPayload = z.infer<typeof gitBuildPayload>;

export const exportOptions = z.strictObject({
  keepVids: z.boolean().optional(),
  staticLinks: z.boolean().optional(),
  includeComments: z.boolean().optional(),
  datasets: z.record(PageId, z.string().min(1).max(256)).optional(),
  mainFlow: z.strictObject({ boardId: BoardId, startId: StartId }).optional(),
  assetMode: z.enum(["local", "public"]).default("local"),
});
export const exportRequest = z.strictObject({
  profile: z.enum(["static", "vite", "agent"]),
  target: z.literal("download"),
  versionId: z.uuid().nullable().default(null),
  options: exportOptions.prefault({}),
});
export const exportJobPayload = z.strictObject({
  projectId: z.uuid(),
  jobId: z.uuid(),
  options: exportOptions.extend({ firstDatasets: z.boolean().optional() }),
});
export type ExportJobPayload = z.infer<typeof exportJobPayload>;

export function exportKey(workspaceId: string, projectId: string, jobId: string) {
  return `exports/${workspaceId}/${projectId}/${jobId}.zip`;
}
