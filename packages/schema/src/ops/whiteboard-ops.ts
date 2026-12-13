import * as Y from "yjs";
import { z } from "zod";
import { ConnectorNode } from "../doc/nodes";
import {
  WireframeBlock,
  newId,
  ShapeNode,
  StickyNode,
  TextNode,
  transact,
  UserId,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
} from "../index";
import {
  CONNECTOR_CAPS,
  CONNECTOR_STYLES,
  type ConnectorCap,
  type ConnectorStyle,
} from "./connector-geometry";
import { createNode } from "./node-ops";
import { SectionColor } from "./section-ops";

/*
 * Whiteboard nodes (03 · Node types): sticky notes, free text and shapes. Their `text` is a
 * Y.Text (see `NodeYShape`), every other field is a plain value merged last writer wins per field.
 * Values a peer wrote badly are read as the defaults below and never rewritten on read.
 */

/** The fixed sticky palette (16 · Colors): the stored `color` is one of these keys. */
export const STICKY_COLORS = ["yellow", "pink", "green", "blue", "violet"] as const;
export type StickyColor = (typeof STICKY_COLORS)[number];
export const StickyColor = z.enum(STICKY_COLORS);
export const DEFAULT_STICKY_COLOR: StickyColor = "yellow";

/** A stored sticky color, or the default when it is not a palette key. */
export function stickyColorOf(value: unknown): StickyColor {
  const parsed = StickyColor.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_STICKY_COLOR;
}

export const STICKY_SIZE = { w: 300, h: 260 } as const;

export const SHAPE_KINDS = ["rect", "ellipse", "diamond", "triangle"] as const;
export type ShapeKind = (typeof SHAPE_KINDS)[number];

/** Fill and stroke of a new shape, per kind (as the mock draws them). */
export const SHAPE_DEFAULTS: Record<ShapeKind, { fill: string; stroke: string }> = {
  rect: { fill: "#E7E2FF", stroke: "#5B3DF5" },
  ellipse: { fill: "#DDF3E9", stroke: "#0F9D6E" },
  diamond: { fill: "#FFF1D6", stroke: "#B54708" },
  triangle: { fill: "#FDE2E4", stroke: "#D33A82" },
};
export const SHAPE_SIZE = { w: 240, h: 160 } as const;
export const DEFAULT_STROKE_WIDTH = 3;
export const DEFAULT_RADIUS = 18;

export const DEFAULT_FONT_SIZE = 32;
/** Height of a text node per unit of font size (one line). */
export const TEXT_LINE_HEIGHT = 1.4;
export const TEXT_WIDTH = 420;

type Rect = { x: number; y: number; w: number; h: number };

const base = (rect: Rect) => ({
  id: newId<"NodeId">(),
  x: rect.x,
  y: rect.y,
  w: rect.w,
  h: rect.h,
  rotation: 0,
  locked: false,
});

/** Adds a sticky note on top of the board; `author` is kept only when it is a user id. */
export function createSticky(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: Rect & { author?: string | null; color?: StickyColor; text?: string },
): StickyNode {
  const author = UserId.safeParse(input.author);
  return StickyNode.parse(
    createNode(project, boardId, {
      ...base(input),
      type: "sticky",
      text: input.text ?? "",
      color: input.color ?? DEFAULT_STICKY_COLOR,
      ...(author.success ? { author: author.data } : {}),
    }),
  );
}

/** Adds a free text node on top of the board. */
export function createText(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: Rect & { fontSize?: number; text?: string },
): TextNode {
  return TextNode.parse(
    createNode(project, boardId, {
      ...base(input),
      type: "text",
      text: input.text ?? "",
      fontSize: input.fontSize ?? DEFAULT_FONT_SIZE,
      align: "left",
    }),
  );
}

/**
 * Adds a shape on top of the board. It starts with an empty text, so the first edit of its inner
 * text never has to create the shared text (two peers creating it at once would lose one).
 */
export function createShape(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: Rect & { shape: ShapeKind },
): ShapeNode {
  return ShapeNode.parse(
    createNode(project, boardId, {
      ...base(input),
      type: "shape",
      shape: input.shape,
      ...SHAPE_DEFAULTS[input.shape],
      strokeWidth: DEFAULT_STROKE_WIDTH,
      text: "",
      ...(input.shape === "rect" ? { radius: DEFAULT_RADIUS } : {}),
    }),
  );
}

/** The editable fields of each whiteboard type, with the values they accept. */
const FIELDS = {
  sticky: { color: StickyColor },
  text: { fontSize: TextNode.shape.fontSize, align: TextNode.shape.align },
  shape: {
    shape: ShapeNode.shape.shape,
    fill: ShapeNode.shape.fill,
    stroke: ShapeNode.shape.stroke,
    strokeWidth: ShapeNode.shape.strokeWidth,
    radius: z.number().nonnegative(),
  },
} as const;

export type WhiteboardType = keyof typeof FIELDS;
export const WHITEBOARD_TYPES = Object.keys(FIELDS) as WhiteboardType[];

/** Whiteboard nodes with a text edited in place (sticky, text, shape). */
export function isWhiteboardType(type: unknown): type is WhiteboardType {
  return typeof type === "string" && type in FIELDS;
}

/** Editable fields of whiteboard nodes without a text edited in place. */
const STYLE_FIELDS = {
  freehand: { stroke: z.string().regex(/^#[\da-f]{6}$/i), width: z.number().positive().max(1000) },
  connector: {
    bend: ConnectorNode.shape.bend.unwrap(),
    elbow: ConnectorNode.shape.elbow.unwrap(),
    labelPosition: ConnectorNode.shape.labelPosition.unwrap(),
    style: z.enum(CONNECTOR_STYLES),
    startCap: z.enum(CONNECTOR_CAPS),
    endCap: z.enum(CONNECTOR_CAPS),
    stroke: z.string().min(1).max(200),
    dashed: z.boolean(),
  },
  section: { fill: SectionColor },
} as const;

const fieldsOf = (type: unknown): Record<string, z.ZodType> | null => {
  if (isWhiteboardType(type)) return FIELDS[type];
  if (type === "freehand") return STYLE_FIELDS.freehand;
  if (type === "connector") return STYLE_FIELDS.connector;
  if (type === "section") return STYLE_FIELDS.section;
  return null;
};

export type WhiteboardPatch = Partial<{
  color: StickyColor;
  fontSize: number;
  align: TextNode["align"];
  shape: ShapeKind;
  fill: string;
  stroke: string;
  width: number;
  strokeWidth: number;
  radius: number;
  bend: ConnectorNode["bend"];
  elbow: ConnectorNode["elbow"];
  labelPosition: number;
  style: ConnectorStyle;
  startCap: ConnectorCap;
  endCap: ConnectorCap;
  dashed: boolean;
}>;

function nodeMap(project: ProjectDocAccessor, boardId: BoardId, id: NodeId) {
  return project.boards.at(boardId)?.record("nodes")?.at(id)?.y ?? null;
}

/**
 * Sets fields of a sticky, text, shape, connector or section node in one user transaction (one
 * undo step).
 * Only the fields its type has are written, and only with valid values; each one merges on its
 * own. Returns whether anything was written.
 */
export function setWhiteboardFields(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  patch: WhiteboardPatch,
): boolean {
  const node = nodeMap(project, boardId, id);
  const fields = fieldsOf(node?.get("type"));
  if (!node || !fields) return false;
  const writes: [string, unknown][] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (key === "shape" && node.has("screen") && value !== "rect") continue;
    const schema = fields[key];
    if (schema === undefined || value === undefined) continue;
    if (!schema.safeParse(value).success || node.get(key) === value) continue;
    writes.push([key, value]);
  }
  if (writes.length === 0) return false;
  transact(project.doc, "user", () => {
    for (const [key, value] of writes) node.set(key, value);
  });
  return true;
}

/** The text of a node as a string, whether it is stored shared or (written by older code) plain. */
export function readNodeText(node: Y.Map<unknown>): string {
  const text: unknown = node.get("text");
  if (text instanceof Y.Text) return text.toJSON();
  return typeof text === "string" ? text : "";
}

/**
 * The shared text of a whiteboard node, for an editor to bind to; null when the node has no
 * Y.Text. Clients never create it: two peers doing so at once would each write their own and
 * one's typing would be lost. New nodes get it at creation, older ones from the version 5
 * migration and, for strings an old peer writes later, from the server (`followLegacyNodeText`).
 */
export function nodeText(project: ProjectDocAccessor, boardId: BoardId, id: NodeId): Y.Text | null {
  const node = nodeMap(project, boardId, id);
  const text: unknown = node?.get(node.get("type") === "connector" ? "label" : "text");
  return text instanceof Y.Text ? text : null;
}

/** Clearing the type removes the optional field. Geometry and styling stay untouched. */
export function setShapeSemantic(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  semantic: WireframeBlock | null,
): boolean {
  const node = nodeMap(project, boardId, id);
  if (node?.get("type") !== "shape" || node.has("component") || node.has("screen")) return false;
  if (
    semantic === null
      ? !node.has("semantic")
      : !WireframeBlock.safeParse(semantic).success || node.get("semantic") === semantic
  )
    return false;
  transact(project.doc, "user", () => {
    if (semantic === null) node.delete("semantic");
    else node.set("semantic", semantic);
  });
  return true;
}
