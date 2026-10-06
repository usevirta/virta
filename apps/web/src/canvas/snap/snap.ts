import { type Rect } from "../coords";
import { MIN_SIZE, boundsOf, handleDirection, type HandleId } from "../selection/transform";
import type { HitBox } from "../selection/hit-test";

/**
 * Snapping engine: pure functions over axis-aligned bounds in board units. A rotated node takes
 * part through its axis-aligned bounds. Each axis snaps on its own.
 */

/** Snap distance on screen, in pixels; the board-space threshold shrinks as the zoom grows. */
export const SNAP_PX = 6;
const EPSILON = 0.01;

export function snapThreshold(zoom: number, px = SNAP_PX): number {
  return px / zoom;
}

export type Axis = "x" | "y";

/** A line across the board: at `value` on `axis`, covering `from`..`to` on the other axis. */
export type SnapGuide = { axis: Axis; value: number; from: number; to: number };

/** An equal-spacing segment along `axis` from `from` to `to`, drawn at `at` on the other axis. */
export type SpacingGuide = { axis: Axis; from: number; to: number; at: number; gap: number };

export type SnapGuides = { guides: SnapGuide[]; spacing: SpacingGuide[] };

export type SnapResult = SnapGuides & { dx: number; dy: number };

const lo = (rect: Rect, axis: Axis) => (axis === "x" ? rect.x : rect.y);
const size = (rect: Rect, axis: Axis) => (axis === "x" ? rect.w : rect.h);
const hi = (rect: Rect, axis: Axis) => lo(rect, axis) + size(rect, axis);
const other = (axis: Axis): Axis => (axis === "x" ? "y" : "x");
const anchors = (rect: Rect, axis: Axis): [number, number, number] => [
  lo(rect, axis),
  lo(rect, axis) + size(rect, axis) / 2,
  hi(rect, axis),
];
const round = (value: number) => Math.round(value * 100) / 100;

function intersects(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

/** Whether two rectangles overlap on `axis` by more than a point. */
function overlaps(a: Rect, b: Rect, axis: Axis): boolean {
  return lo(a, axis) < hi(b, axis) && lo(b, axis) < hi(a, axis);
}

/**
 * Rectangles a gesture may snap to: the visible nodes (inside the viewport, widened by the
 * threshold) that are not part of the moving selection. Connectors have no box worth aligning to.
 */
export function snapTargets(
  nodes: readonly { id: string; box: HitBox & { type: string } }[],
  exclude: ReadonlySet<string>,
  visible: Rect,
  threshold: number,
): Rect[] {
  const view = {
    x: visible.x - threshold,
    y: visible.y - threshold,
    w: visible.w + threshold * 2,
    h: visible.h + threshold * 2,
  };
  const result: Rect[] = [];
  for (const node of nodes) {
    if (exclude.has(node.id) || node.box.type === "connector") continue;
    const bounds = boundsOf(node.box);
    if (intersects(bounds, view)) result.push(bounds);
  }
  return result;
}

/** Smallest offset that lines one anchor of `moving` up with one of a target's, within threshold. */
function bestAlign(
  moving: Rect,
  targets: readonly Rect[],
  axis: Axis,
  threshold: number,
): number | null {
  let best: number | null = null;
  for (const target of targets) {
    for (const mine of anchors(moving, axis)) {
      for (const theirs of anchors(target, axis)) {
        const d = theirs - mine;
        if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best))) best = d;
      }
    }
  }
  return best;
}

/** The guide line at `value` over `moving` and every target that has an anchor there. */
function guideAt(moving: Rect, targets: readonly Rect[], axis: Axis, value: number): SnapGuide {
  const cross = other(axis);
  let from = lo(moving, cross);
  let to = hi(moving, cross);
  for (const target of targets) {
    if (!anchors(target, axis).some((anchor) => Math.abs(anchor - value) < EPSILON)) continue;
    from = Math.min(from, lo(target, cross));
    to = Math.max(to, hi(target, cross));
  }
  return { axis, value, from, to };
}

type GapRef = { before: Rect; after: Rect };
type SpacingMatch = { d: number; gaps: GapRef[] };

/**
 * Equal spacing along `axis`: the moving rectangle centered between its two neighbors, or placed
 * so its gap to a neighbor equals the gap between that neighbor and the next one.
 */
function spacingMatch(
  moving: Rect,
  targets: readonly Rect[],
  axis: Axis,
  threshold: number,
): SpacingMatch | null {
  const cross = other(axis);
  const near = targets.filter((target) => overlaps(moving, target, cross));
  const before = near
    .filter((t) => hi(t, axis) <= lo(moving, axis))
    .sort((a, b) => hi(b, axis) - hi(a, axis));
  const after = near
    .filter((t) => lo(t, axis) >= hi(moving, axis))
    .sort((a, b) => lo(a, axis) - lo(b, axis));
  const found: SpacingMatch[] = [];
  const left = before[0];
  const right = after[0];
  if (left && right) {
    const free = lo(right, axis) - hi(left, axis) - size(moving, axis);
    if (free > 0) {
      const d = hi(left, axis) + free / 2 - lo(moving, axis);
      found.push({
        d,
        gaps: [
          { before: left, after: moving },
          { before: moving, after: right },
        ],
      });
    }
  }
  const farLeft = before[1];
  if (left && farLeft) {
    const gap = lo(left, axis) - hi(farLeft, axis);
    if (gap > 0) {
      found.push({
        d: hi(left, axis) + gap - lo(moving, axis),
        gaps: [
          { before: farLeft, after: left },
          { before: left, after: moving },
        ],
      });
    }
  }
  const farRight = after[1];
  if (right && farRight) {
    const gap = lo(farRight, axis) - hi(right, axis);
    if (gap > 0) {
      found.push({
        d: lo(right, axis) - gap - hi(moving, axis),
        gaps: [
          { before: moving, after: right },
          { before: right, after: farRight },
        ],
      });
    }
  }
  let best: SpacingMatch | null = null;
  for (const match of found) {
    if (Math.abs(match.d) <= threshold && (best === null || Math.abs(match.d) < Math.abs(best.d))) {
      best = match;
    }
  }
  return best;
}

/** Where a spacing segment sits on the cross axis: the middle of what its rectangles share. */
function crossMiddle(refs: readonly Rect[], moving: Rect, axis: Axis): number {
  const cross = other(axis);
  const from = Math.max(...refs.map((r) => lo(r, cross)));
  const to = Math.min(...refs.map((r) => hi(r, cross)));
  return from <= to ? (from + to) / 2 : lo(moving, cross) + size(moving, cross) / 2;
}

/**
 * Snaps a rectangle being moved by the offset it needs on each axis: edges and centers against
 * the targets' edges and centers first, then equal spacing. `moving` is where the pointer put it.
 */
export function snapMove(moving: Rect, targets: readonly Rect[], threshold: number): SnapResult {
  const offsets = { x: 0, y: 0 };
  const edge: Partial<Record<Axis, boolean>> = {};
  const spaced: Partial<Record<Axis, SpacingMatch>> = {};
  for (const axis of ["x", "y"] as const) {
    const aligned = bestAlign(moving, targets, axis, threshold);
    if (aligned !== null) {
      offsets[axis] = round(aligned);
      edge[axis] = true;
      continue;
    }
    const match = spacingMatch(moving, targets, axis, threshold);
    if (match) {
      offsets[axis] = round(match.d);
      spaced[axis] = match;
    }
  }
  const final: Rect = { ...moving, x: moving.x + offsets.x, y: moving.y + offsets.y };
  const guides: SnapGuide[] = [];
  const spacing: SpacingGuide[] = [];
  for (const axis of ["x", "y"] as const) {
    if (edge[axis]) {
      const values = anchors(final, axis);
      const hits = values.filter((value) =>
        targets.some((t) => anchors(t, axis).some((a) => Math.abs(a - value) < EPSILON)),
      );
      for (const value of hits) guides.push(guideAt(final, targets, axis, value));
    }
    const match = spaced[axis];
    if (match) {
      for (const { before, after } of match.gaps) {
        const a = before === moving ? final : before;
        const b = after === moving ? final : after;
        spacing.push({
          axis,
          from: hi(a, axis),
          to: lo(b, axis),
          at: crossMiddle([a, b], final, axis),
          gap: lo(b, axis) - hi(a, axis),
        });
      }
    }
  }
  return { dx: offsets.x, dy: offsets.y, guides, spacing };
}

/**
 * Snaps the edge a resize handle drags against the targets' edges and centers. Only upright
 * frames snap; the opposite edge stays where it is.
 */
export function snapResize(
  frame: HitBox,
  handle: HandleId,
  targets: readonly Rect[],
  threshold: number,
): { frame: HitBox; guides: SnapGuide[] } {
  if (frame.rotation % 360 !== 0) return { frame, guides: [] };
  const { hx, hy } = handleDirection(handle);
  let next: HitBox = frame;
  const snapped: { axis: Axis; value: number }[] = [];
  for (const [axis, direction] of [
    ["x", hx],
    ["y", hy],
  ] as const) {
    if (direction === 0) continue;
    const edge = direction < 0 ? lo(next, axis) : hi(next, axis);
    const d = bestAlign({ x: edge, y: edge, w: 0, h: 0 }, targets, axis, threshold);
    if (d === null) continue;
    const length = size(next, axis) + direction * d;
    if (length < MIN_SIZE) continue;
    const origin = direction < 0 ? lo(next, axis) + d : lo(next, axis);
    next = axis === "x" ? { ...next, x: origin, w: length } : { ...next, y: origin, h: length };
    snapped.push({ axis, value: edge + d });
  }
  const guides = snapped.map(({ axis, value }) => guideAt(next, targets, axis, value));
  return { frame: next, guides };
}
