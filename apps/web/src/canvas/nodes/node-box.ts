import { NodeType, PageId } from "@virta/schema";
import { z } from "zod";
import { unionRects, type Rect } from "../coords";
import type * as Y from "yjs";

/** What every renderer needs to place a node: the NodeBase geometry plus type and name. */
export const NodeBox = z.object({
  type: NodeType,
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
  rotation: z.number().catch(0),
  name: z.string().optional().catch(undefined),
  /** Frames: the page they show. */
  pageId: PageId.optional().catch(undefined),
});
export type NodeBox = z.infer<typeof NodeBox>;

/**
 * Render limits for peer geometry: finite but absurd values (a buggy or hostile peer) would break
 * layout and the camera fit. Coordinates are clamped to +-MAX_COORD, sizes to MAX_SIZE and the
 * rotation is folded into (-360, 360). Applies to rendering only; the document is untouched.
 */
export const MAX_COORD = 1e6;
export const MAX_SIZE = 1e5;

const clamp = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));

/** A node as stored by a peer: anything that does not validate is not drawn. */
export function readNodeBox(node: Y.Map<unknown>): NodeBox | null {
  const parsed = NodeBox.safeParse({
    type: node.get("type"),
    x: node.get("x"),
    y: node.get("y"),
    w: node.get("w"),
    h: node.get("h"),
    rotation: node.get("rotation"),
    name: node.get("name"),
    pageId: node.get("pageId"),
  });
  if (!parsed.success) return null;
  const { x, y, w, h, rotation } = parsed.data;
  return {
    ...parsed.data,
    x: clamp(x, MAX_COORD),
    y: clamp(y, MAX_COORD),
    w: Math.min(w, MAX_SIZE),
    h: Math.min(h, MAX_SIZE),
    rotation: rotation % 360,
  };
}

export function sameBox(a: NodeBox | null, b: NodeBox | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.type === b.type &&
    a.x === b.x &&
    a.y === b.y &&
    a.w === b.w &&
    a.h === b.h &&
    a.rotation === b.rotation &&
    a.name === b.name &&
    a.pageId === b.pageId
  );
}

/** Axis-aligned bounds of a node rotated (degrees) around its center. */
export function rotatedBounds(box: Pick<NodeBox, "x" | "y" | "w" | "h" | "rotation">): Rect {
  if (box.rotation % 360 === 0) return { x: box.x, y: box.y, w: box.w, h: box.h };
  const angle = (box.rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const w = box.w * cos + box.h * sin;
  const h = box.w * sin + box.h * cos;
  return { x: box.x + box.w / 2 - w / 2, y: box.y + box.h / 2 - h / 2, w, h };
}

/** Bounds of every valid node, for "zoom to fit"; null when the board has none. */
export function contentBounds(nodes: Iterable<Y.Map<unknown>>): Rect | null {
  const rects: Rect[] = [];
  for (const node of nodes) {
    const box = readNodeBox(node);
    if (box) rects.push(rotatedBounds(box));
  }
  return unionRects(rects);
}
