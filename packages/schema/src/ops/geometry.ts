import { z } from "zod";
import { NodeType, PageId } from "../index";
import type * as Y from "yjs";

export type Point = { x: number; y: number };
/** A rectangle in board units. */
export type Rect = { x: number; y: number; w: number; h: number };
/** Geometry of a node as hit testing sees it: its box, rotated around its center (degrees). */
export type HitBox = { x: number; y: number; w: number; h: number; rotation: number };

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

export function rotatePoint(point: Point, center: Point, degrees: number): Point {
  const angle = toRadians(degrees);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos };
}

export function centerOf(box: HitBox): Point {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

/** The four corners in board space, clockwise from the top left. */
export function corners(box: HitBox): [Point, Point, Point, Point] {
  const center = centerOf(box);
  const raw: [Point, Point, Point, Point] = [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h },
  ];
  if (box.rotation % 360 === 0) return raw;
  return raw.map((corner) => rotatePoint(corner, center, box.rotation)) as typeof raw;
}

/** Axis-aligned bounds of a rotated box. */
export function boundsOf(box: HitBox): Rect {
  const points = corners(box);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** What every renderer needs to place a node: the NodeBase geometry plus type and name. */
export const NodeBox = z.object({
  type: NodeType,
  shape: z.string().optional().catch(undefined),
  radius: z.number().nonnegative().optional().catch(undefined),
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
 * Limits for peer geometry: finite but absurd values (a buggy or hostile peer) would break
 * layout and the camera fit. Coordinates are clamped to +-MAX_COORD, sizes to MAX_SIZE and the
 * rotation is folded into (-360, 360). The document itself is untouched.
 */
export const MAX_COORD = 1e6;
export const MAX_SIZE = 1e5;

const clamp = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));

/** A node as stored by a peer: anything that does not validate is not drawn. */
export function readNodeBox(node: Y.Map<unknown>): NodeBox | null {
  const parsed = NodeBox.safeParse({
    type: node.get("type"),
    shape: node.get("shape"),
    radius: node.get("radius"),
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
