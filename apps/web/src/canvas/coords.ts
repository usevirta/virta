/**
 * Board and screen coordinates.
 *
 * The board is an unbounded plane. The camera places it on the canvas element:
 * `screen = board * zoom + (x, y)`, with screen points measured from the canvas top-left corner.
 */

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
/** A rectangle in board units. */
export type Rect = { x: number; y: number; w: number; h: number };
export type Camera = { x: number; y: number; zoom: number };

export function boardToScreen(point: Point, camera: Camera): Point {
  return { x: point.x * camera.zoom + camera.x, y: point.y * camera.zoom + camera.y };
}

export function screenToBoard(point: Point, camera: Camera): Point {
  return { x: (point.x - camera.x) / camera.zoom, y: (point.y - camera.y) / camera.zoom };
}

/** Converts window (client) coordinates, like a pointer event's, to canvas-relative ones. */
export function clientToScreen(client: Point, origin: { left: number; top: number }): Point {
  return { x: client.x - origin.left, y: client.y - origin.top };
}

/** Rectangle of the board that is visible in a canvas of the given size. */
export function visibleBoardRect(camera: Camera, size: Size): Rect {
  const topLeft = screenToBoard({ x: 0, y: 0 }, camera);
  return { x: topLeft.x, y: topLeft.y, w: size.width / camera.zoom, h: size.height / camera.zoom };
}

/** Smallest rectangle containing all the given ones; null when there are none. */
export function unionRects(rects: readonly Rect[]): Rect | null {
  const [first, ...rest] = rects;
  if (!first) return null;
  let x1 = first.x;
  let y1 = first.y;
  let x2 = first.x + first.w;
  let y2 = first.y + first.h;
  for (const r of rest) {
    x1 = Math.min(x1, r.x);
    y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w);
    y2 = Math.max(y2, r.y + r.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
