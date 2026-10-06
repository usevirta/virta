import { unionRects, type Point, type Rect } from "../coords";
import { centerOf, corners, rotatePoint, type HitBox } from "./hit-test";

/** Position, size and rotation of one node. */
export type Geometry = HitBox;
export type GeometryMap = ReadonlyMap<string, Geometry>;

/** Smallest size a resize may produce, in board units. */
export const MIN_SIZE = 1;
export const SHIFT_STEP = 10;
export const ROTATE_SNAP = 15;

/** Axis-aligned bounds of a rotated box. */
export function boundsOf(box: HitBox): Rect {
  const points = corners(box);
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/**
 * The box the transform handles frame: a single node keeps its own (rotated) box, several nodes
 * share the axis-aligned union of their bounds.
 */
export function selectionFrame(boxes: readonly HitBox[]): HitBox | null {
  const [only, ...rest] = boxes;
  if (!only) return null;
  if (rest.length === 0) return only;
  const union = unionRects(boxes.map(boundsOf));
  return union ? { ...union, rotation: 0 } : null;
}

export type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const HANDLES: readonly HandleId[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Direction of a handle on each axis: -1 left/top, 1 right/bottom, 0 none. */
export function handleDirection(handle: HandleId): { hx: -1 | 0 | 1; hy: -1 | 0 | 1 } {
  return {
    hx: handle.includes("w") ? -1 : handle.includes("e") ? 1 : 0,
    hy: handle.includes("n") ? -1 : handle.includes("s") ? 1 : 0,
  };
}

export type ResizeOptions = { keepRatio?: boolean; fromCenter?: boolean };

/**
 * New frame when `handle` is dragged by `delta` (board units, world axes). The opposite handle
 * (or the center, with `fromCenter`) stays where it is; the drag is measured along the frame's own
 * axes so a rotated frame resizes along its edges. `keepRatio` scales both sides alike.
 */
export function resizeFrame(
  frame: HitBox,
  handle: HandleId,
  delta: Point,
  { keepRatio = false, fromCenter = false }: ResizeOptions = {},
): HitBox {
  const { hx, hy } = handleDirection(handle);
  const center = centerOf(frame);
  const local = rotatePoint(
    { x: delta.x + center.x, y: delta.y + center.y },
    center,
    -frame.rotation,
  );
  const factor = fromCenter ? 2 : 1;
  let w = hx === 0 ? frame.w : Math.max(MIN_SIZE, frame.w + hx * (local.x - center.x) * factor);
  let h = hy === 0 ? frame.h : Math.max(MIN_SIZE, frame.h + hy * (local.y - center.y) * factor);
  if (keepRatio && frame.w > 0 && frame.h > 0) {
    const scale =
      hx !== 0 && hy !== 0
        ? Math.max(w / frame.w, h / frame.h)
        : hx !== 0
          ? w / frame.w
          : h / frame.h;
    w = Math.max(MIN_SIZE, frame.w * scale);
    h = Math.max(MIN_SIZE, frame.h * scale);
  }
  // The fixed point in world space, then the center that keeps it fixed at the new size.
  const anchor: Point = fromCenter
    ? { x: 0, y: 0 }
    : { x: (-hx * frame.w) / 2, y: (-hy * frame.h) / 2 };
  const fixed = rotatePoint(
    { x: center.x + anchor.x, y: center.y + anchor.y },
    center,
    frame.rotation,
  );
  const next: Point = fromCenter ? { x: 0, y: 0 } : { x: (-hx * w) / 2, y: (-hy * h) / 2 };
  const offset = rotatePoint({ x: next.x, y: next.y }, { x: 0, y: 0 }, frame.rotation);
  const nextCenter = { x: fixed.x - offset.x, y: fixed.y - offset.y };
  return { x: nextCenter.x - w / 2, y: nextCenter.y - h / 2, w, h, rotation: frame.rotation };
}

/**
 * Maps nodes from the old frame to the resized one. A single node takes the new frame as is. Several
 * nodes keep their place inside it: centers scale around the frame center, sizes scale with the
 * frame, rotations stay.
 */
export function applyResize(
  nodes: GeometryMap,
  from: HitBox,
  to: HitBox,
  single: boolean,
): Map<string, Geometry> {
  const result = new Map<string, Geometry>();
  if (single) {
    for (const id of nodes.keys()) result.set(id, to);
    return result;
  }
  const sx = from.w === 0 ? 1 : to.w / from.w;
  const sy = from.h === 0 ? 1 : to.h / from.h;
  const a = centerOf(from);
  const b = centerOf(to);
  for (const [id, node] of nodes) {
    const c = centerOf(node);
    const center = { x: b.x + (c.x - a.x) * sx, y: b.y + (c.y - a.y) * sy };
    const w = node.w * sx;
    const h = node.h * sy;
    result.set(id, { x: center.x - w / 2, y: center.y - h / 2, w, h, rotation: node.rotation });
  }
  return result;
}

/** Angle in degrees of `point` seen from `center`, 0 pointing up, clockwise. */
export function angleAround(center: Point, point: Point): number {
  return (Math.atan2(point.x - center.x, -(point.y - center.y)) * 180) / Math.PI;
}

/** Rotates nodes rigidly by `degrees` around `center`: each center orbits it and each rotation adds up. */
export function applyRotation(
  nodes: GeometryMap,
  center: Point,
  degrees: number,
): Map<string, Geometry> {
  const result = new Map<string, Geometry>();
  for (const [id, node] of nodes) {
    const c = rotatePoint(centerOf(node), center, degrees);
    result.set(id, {
      x: c.x - node.w / 2,
      y: c.y - node.h / 2,
      w: node.w,
      h: node.h,
      rotation: node.rotation + degrees,
    });
  }
  return result;
}

/** Snaps a rotation to a step (Shift while rotating). */
export function snapAngle(degrees: number, step = ROTATE_SNAP): number {
  return Math.round(degrees / step) * step;
}

export function translateAll(nodes: GeometryMap, dx: number, dy: number): Map<string, Geometry> {
  const result = new Map<string, Geometry>();
  for (const [id, node] of nodes) result.set(id, { ...node, x: node.x + dx, y: node.y + dy });
  return result;
}
