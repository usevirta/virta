import type { Point, Rect } from "../coords";

/** Geometry of a node as hit testing sees it: its box, rotated around its center (degrees). */
export type HitBox = { x: number; y: number; w: number; h: number; rotation: number };
export type HitItem<Id extends string = string> = { id: Id } & HitBox;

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

/** Whether a board point is inside the (rotated) box; `slop` widens it, in board units. */
export function containsPoint(box: HitBox, point: Point, slop = 0): boolean {
  const local = rotatePoint(point, centerOf(box), -box.rotation);
  return (
    local.x >= box.x - slop &&
    local.x <= box.x + box.w + slop &&
    local.y >= box.y - slop &&
    local.y <= box.y + box.h + slop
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
    if (item && containsPoint(item, point, slop)) return item.id;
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
