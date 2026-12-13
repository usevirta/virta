import { z } from "zod";
import { FlowTrigger } from "./flow";
import {
  AssetId,
  CollectionId,
  ComponentId,
  LibraryId,
  ModeId,
  NodeId,
  PageId,
  SnapshotId,
  StyleId,
  UserId,
} from "./ids";
import { WireframeBlock, WireframeLayout, WireframeMeta } from "./wireframe";

export const NodeType = z.enum([
  "frame",
  "section",
  "group",
  "sticky",
  "text",
  "shape",
  "connector",
  "freehand",
  "image",
]);
export type NodeType = z.infer<typeof NodeType>;

/**
 * A stacking key: base-62 digits read as a fraction, compared as plain strings, never ending with
 * the smallest digit (so a key always exists strictly between two different keys).
 */
export const ZKey = z.string().regex(/^[0-9A-Za-z]*[1-9A-Za-z]$/);

export const NodeBase = z.object({
  id: NodeId,
  type: NodeType,
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
  rotation: z.number(),
  parentId: NodeId.optional(),
  locked: z.boolean(),
  name: z.string().optional(),
  /**
   * Fractional stacking key: the board's z-order is its nodes sorted by `(z, id)` (schema version
   * 4). Assigned by the operations that add or move nodes. A key a peer wrote badly reads as
   * missing (the node sorts at the bottom) instead of making the whole node invalid.
   */
  z: ZKey.optional().catch(undefined),
});
export type NodeBase = z.infer<typeof NodeBase>;

export const FrameNode = NodeBase.extend({
  type: z.literal("frame"),
  pageId: PageId,
  snapshotId: SnapshotId.nullable(),
  viewport: z.object({
    breakpointId: z.string().optional(),
    width: z.number().positive(),
    height: z.union([z.number().positive(), z.literal("auto")]),
  }),
  dataset: z.string().optional(),
  modes: z.record(CollectionId, ModeId).optional(),
  gridOverlay: StyleId.nullable().optional(),
  clip: z.boolean(),
});
export type FrameNode = z.infer<typeof FrameNode>;

export const SectionNode = NodeBase.extend({
  type: z.literal("section"),
  fill: z.string(),
  role: z.enum(["default", "wireframe"]),
  wireframe: WireframeMeta.optional(),
});
export type SectionNode = z.infer<typeof SectionNode>;

export const GroupNode = NodeBase.extend({ type: z.literal("group") });
export type GroupNode = z.infer<typeof GroupNode>;

export const StickyNode = NodeBase.extend({
  type: z.literal("sticky"),
  text: z.string(),
  color: z.string(),
  author: UserId.optional(),
  annotates: NodeId.optional(),
});
export type StickyNode = z.infer<typeof StickyNode>;

export const TextNode = NodeBase.extend({
  type: z.literal("text"),
  text: z.string(),
  fontSize: z.number().positive(),
  align: z.enum(["left", "center", "right"]),
});
export type TextNode = z.infer<typeof TextNode>;

export const ShapeNode = NodeBase.extend({
  type: z.literal("shape"),
  shape: z.enum(["rect", "ellipse", "diamond", "triangle"]),
  fill: z.string(),
  stroke: z.string(),
  strokeWidth: z.number().nonnegative(),
  text: z.string().optional(),
  radius: z.number().nonnegative().optional(),
  semantic: WireframeBlock.optional(),
  component: z
    .object({
      libraryId: LibraryId,
      componentId: ComponentId,
      attrs: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  layout: WireframeLayout.optional(),
  repeat: z.number().int().min(2).optional(),
  screen: z.object({ key: z.string().min(1), breakpointId: z.string() }).optional(),
});
export type ShapeNode = z.infer<typeof ShapeNode>;

const fraction = z.number().min(0).max(1);
export const ConnectorAnchor = z.union([
  z.enum(["top", "right", "bottom", "left"]),
  z.object({ x: fraction, y: fraction }),
]);
const ConnectorEnd = z.object({
  nodeId: NodeId.optional(),
  anchor: ConnectorAnchor.optional(),
  x: z.number(),
  y: z.number(),
});
const offset = z.number().min(-100000).max(100000);
const ConnectorCap = z.enum(["none", "arrow", "triangle", "dot", "bar"]);

export const ConnectorNode = NodeBase.extend({
  type: z.literal("connector"),
  start: ConnectorEnd,
  end: ConnectorEnd,
  style: z.enum(["straight", "elbow", "curved"]),
  startCap: ConnectorCap,
  endCap: ConnectorCap,
  label: z.string().optional(),
  labelPosition: fraction.optional(),
  bend: z.object({ x: offset, y: offset }).nullable().optional(),
  elbow: z
    .object({ axis: z.enum(["x", "y"]), offset })
    .nullable()
    .optional(),
  stroke: z.string(),
  dashed: z.boolean(),
  proposalId: z.string().optional(),
  trigger: FlowTrigger.optional(),
});
export type ConnectorNode = z.infer<typeof ConnectorNode>;

export const FreehandNode = NodeBase.extend({
  type: z.literal("freehand"),
  points: z.array(z.number()),
  stroke: z.string(),
  width: z.number().positive(),
});
export type FreehandNode = z.infer<typeof FreehandNode>;

export const ImageNode = NodeBase.extend({ type: z.literal("image"), assetId: AssetId });
export type ImageNode = z.infer<typeof ImageNode>;

export const Node = z.discriminatedUnion("type", [
  FrameNode,
  SectionNode,
  GroupNode,
  StickyNode,
  TextNode,
  ShapeNode,
  ConnectorNode,
  FreehandNode,
  ImageNode,
]);
export type Node = z.infer<typeof Node>;
