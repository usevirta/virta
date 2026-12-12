import { z } from "zod";
import { Action, KnownAction } from "../doc/actions";
import { BoardId, NodeId, PageId, SnapshotId, Vid } from "../doc/ids";
import { FrameNode } from "../doc/nodes";
import { Snapshot } from "../doc/snapshot";

export const RENDER_TIMEOUT_MS = 30_000;
export const MAX_PNG_BYTES = 3 * 1024 * 1024;
export const MAX_DOM_NODES = 1000;
export const MAX_RENDER_SIDE = 4096;
const side = z.int().positive().max(MAX_RENDER_SIDE);
export const pageTarget = z.strictObject({
  pageId: PageId,
  snapshotId: SnapshotId.nullable().optional(),
  viewport: z.strictObject({ width: side, height: side }),
});
export const boardTarget = z
  .strictObject({
    boardId: BoardId,
    area: z
      .strictObject({
        x: z.number(),
        y: z.number(),
        w: z.number().positive(),
        h: z.number().positive(),
      })
      .optional(),
    nodeId: NodeId.optional(),
  })
  .refine(({ area, nodeId }) => !!area !== !!nodeId, "Supply exactly one of area or nodeId");
export const renderRequest = z.discriminatedUnion("kind", [
  pageTarget.extend({ kind: z.enum(["page.render", "page.dom"]) }),
  boardTarget.safeExtend({ kind: z.literal("board.render") }),
]);
export const quickPreset = z
  .strictObject({
    kind: z.enum(["hover", "focus", "open", "checked", "value"]),
    target: z.union([z.strictObject({ vid: Vid }), z.strictObject({ css: z.string().min(1) })]),
    value: z.string().optional(),
  })
  .refine(
    (p) => (p.kind === "value") === (p.value !== undefined),
    "Supply value only for the value preset",
  );

export const replayRequest = z.strictObject({
  kind: z.literal("snapshot.replay"),
  pageId: PageId,
  snapshotId: SnapshotId,
  actions: z.array(Action),
  preset: quickPreset.optional(),
  frame: FrameNode.pick({ viewport: true, h: true, dataset: true, modes: true })
    .strict()
    .optional(),
});
export const replayRepairsMessage = z
  .array(
    z.object({
      actionIndex: z.int().nonnegative(),
      proposedVid: z.string().min(1).max(64),
    }),
  )
  .max(1000);
export const replayResult = z.object({
  repairs: Snapshot.shape.repair.unwrap().max(1000),
  failedActionIndex: z.int().nonnegative().nullable(),
  presetAction: KnownAction.optional(),
});
export const renderJob = z.strictObject({
  projectId: z.uuid(),
  request: z.union([renderRequest, replayRequest]),
  expiresAt: z.int().positive(),
  requestId: z.uuid(),
});
export type RenderJob = z.infer<typeof renderJob>;
export const renderKey = (id: string) => "render:result:" + id;
export const domResult = z.object({
  truncated: z.boolean(),
  nodes: z
    .array(
      z.object({
        vid: z.string().max(128),
        parent: z.int().nonnegative().nullable(),
        role: z.string().max(64),
        name: z.string().max(256),
        text: z.string().max(512),
        rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
      }),
    )
    .max(MAX_DOM_NODES),
});
export const renderResult = z.union([
  domResult,
  replayResult,
  z.object({
    png: z
      .string()
      .max((4 * MAX_PNG_BYTES) / 3)
      .base64(),
  }),
  z.object({ failure: z.enum(["not_found", "too_large", "timeout", "snapshot", "failed"]) }),
]);
export type RenderResult = z.infer<typeof renderResult>;
