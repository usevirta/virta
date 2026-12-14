import type { CameraStore } from "./camera";
import type { Point } from "./coords";

const TAP_DISTANCE = 8;
const TAP_DURATION_MS = 500;

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Tracks a board gesture in canvas-relative pixels. A second pointer rules out a tap until
 * all pointers have lifted, even when the remaining finger carries on panning.
 */
export function createTouchGestures(
  camera: Pick<CameraStore, "panBy" | "zoomAt">,
  onTap: (point: Point) => void,
) {
  const points = new Map<number, Point>();
  let tap: { start: Point; time: number } | null = null;

  return {
    down(id: number, point: Point, time: number) {
      points.set(id, point);
      tap = points.size === 1 ? { start: point, time } : null;
    },
    move(id: number, point: Point) {
      const previous = points.get(id);
      if (!previous) return;
      points.set(id, point);
      const dx = point.x - previous.x;
      const dy = point.y - previous.y;
      if (points.size === 1) {
        if (tap && distance(tap.start, point) >= TAP_DISTANCE) tap = null;
        camera.panBy(dx, dy);
      } else if (points.size === 2) {
        const [first, second] = points.values();
        const other = first === point ? second : first;
        if (!other) return;
        const before = distance(previous, other);
        const after = distance(point, other);
        // Zoom about the old midpoint, then carry it to the new midpoint.
        if (before > 0 && after > 0) {
          camera.zoomAt(after / before, {
            x: (previous.x + other.x) / 2,
            y: (previous.y + other.y) / 2,
          });
        }
        camera.panBy(dx / 2, dy / 2);
      }
    },
    up(id: number, point: Point, time: number) {
      if (!points.delete(id)) return;
      const candidate = tap;
      tap = null;
      if (
        candidate &&
        time - candidate.time < TAP_DURATION_MS &&
        distance(candidate.start, point) < TAP_DISTANCE
      ) {
        onTap(point);
      }
    },
    cancel(id: number) {
      if (points.delete(id)) tap = null;
    },
  };
}
