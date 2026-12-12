import { centerOf, corners, rotatePoint, type HitBox } from "@virta/schema/ops";
import type { Point, Rect } from "../coords";

/** An item to hit test: its box, or its own test when the box is too coarse (a connector line). */
export type HitItem<Id extends string = string> = {
  id: Id;
  type?: string;
  hit?: (point: Point) => boolean;
} & HitBox;

export { centerOf, corners, rotatePoint, type HitBox };

/** Whether a board point is inside the (rotated) box; `slop` widens it, in board units. */
export function containsPoint(box: HitBox & { type?: string }, point: Point, slop = 0): boolean {
  const local = rotatePoint(point, centerOf(box), -box.rotation);
  const minimum = box.type === "freehand" ? 8 : 0;
  const padX = slop + Math.max(0, minimum - box.w) / 2;
  const padY = slop + Math.max(0, minimum - box.h) / 2;
  return (
    local.x >= box.x - padX &&
    local.x <= box.x + box.w + padX &&
    local.y >= box.y - padY &&
    local.y <= box.y + box.h + padY
  );
}

/** The topmost item under the point. `items` are in z-order (last = on top). */
export function hitTest<Id extends string>(
  items: readonly HitItem<Id>[],
  point: Point,
  slop = 0,
): Id | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item && (item.hit ? item.hit(point) : containsPoint(item, point, slop))) return item.id;
  }
  return null;
}

type Axis = { x: number; y: number };

function projection(points: readonly Point[], axis: Axis): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (const point of points) {
    const value = point.x * axis.x + point.y * axis.y;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return [min, max];
}

function axesOf(shape: readonly Point[]): Axis[] {
  const [a, b, c] = shape;
  if (!a || !b || !c) return [];
  return [
    { x: b.x - a.x, y: b.y - a.y },
    { x: c.x - b.x, y: c.y - b.y },
  ].filter((axis) => axis.x !== 0 || axis.y !== 0);
}

/**
 * Whether a rectangle (the marquee, axis aligned) and a rotated box overlap or touch. Separating
 * axis test over the edge directions of both convex shapes.
 */
export function rectIntersectsBox(rect: Rect, box: HitBox): boolean {
  const rectShape = corners({ ...rect, rotation: 0 });
  const boxShape = corners(box);
  const axes = [...axesOf(rectShape), ...axesOf(boxShape)];
  // A zero-size box has no edges of its own: the rect axes still decide.
  for (const axis of axes) {
    const [minA, maxA] = projection(rectShape, axis);
    const [minB, maxB] = projection(boxShape, axis);
    if (maxA < minB || maxB < minA) return false;
  }
  return true;
}

/** Whether the rectangle fully contains the (rotated) box. */
export function rectContainsBox(rect: Rect, box: HitBox): boolean {
  return corners(box).every(
    (p) => p.x >= rect.x && p.x <= rect.x + rect.w && p.y >= rect.y && p.y <= rect.y + rect.h,
  );
}

/**
 * Items the marquee selects: every item it intersects (Figma behaviour; a drag does not have to
 * enclose a node to pick it). Result in z-order.
 */
export function marqueeHits<Id extends string>(items: readonly HitItem<Id>[], rect: Rect): Id[] {
  return items.filter((item) => rectIntersectsBox(rect, item)).map((item) => item.id);
}
