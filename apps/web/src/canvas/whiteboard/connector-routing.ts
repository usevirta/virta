import {
  connectorEndsIn,
  isAttachableType,
  type BoardNode,
  type ConnectorStyle,
  type ResolvedEnd,
} from "@virta/schema/ops";
import { containsPoint } from "../selection/hit-test";
import type { Point } from "../coords";
import type * as Y from "yjs";

export { boundaryPoint, resolveConnectorEnds, sideMidpoint, sideToward } from "@virta/schema/ops";

/*
 * The path of a connector between its two resolved ends (see `resolveConnectorEnds`): straight,
 * elbow (orthogonal segments leaving each end along its direction) or curved (a cubic Bézier
 * leaving each end along its direction).
 */

/** Length of the first segment an elbow route takes out of an end before it may turn. */
export const ELBOW_STUB = 24;

export type Route = {
  /** SVG path data. */
  d: string;
  /** The path as a polyline (a curve is sampled), for hit testing. */
  points: Point[];
  /** Where the label sits: half way along the path. */
  label: Point;
  /** Unit directions the path arrives with at each end, pointing out of the path (for caps). */
  startTip: Point;
  endTip: Point;
};

const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6;
const add = (p: Point, d: Point, k: number): Point => ({ x: p.x + d.x * k, y: p.y + d.y * k });
const horizontal = (direction: Point) => Math.abs(direction.x) >= Math.abs(direction.y);

/** Drops repeated points and the middle of three points on one line. */
export function simplify(points: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (const point of points) {
    if (out.length > 0 && same(out[out.length - 1] as Point, point)) continue;
    const a = out[out.length - 2];
    const b = out[out.length - 1];
    if (a && b && ((a.x === b.x && b.x === point.x) || (a.y === b.y && b.y === point.y))) {
      out[out.length - 1] = point;
      continue;
    }
    out.push(point);
  }
  return out;
}

/** Swaps x and y, to route vertical cases with the horizontal code. */
const flip = (p: Point): Point => ({ x: p.y, y: p.x });

/** Both ends leave horizontally (`start` to the right or left, `end` likewise). */
function sameAxis(start: Point, startDir: Point, end: Point, endDir: Point, stub: number): Point[] {
  const out1 = add(start, startDir, stub);
  const out2 = add(end, endDir, stub);
  const sx = Math.sign(startDir.x) || 1;
  const ex = Math.sign(endDir.x) || 1;
  if (sx !== ex && (out2.x - out1.x) * sx >= 0) {
    // Facing each other with room between: one vertical step half way.
    const mid = (start.x + end.x) / 2;
    return [start, { x: mid, y: start.y }, { x: mid, y: end.y }, end];
  }
  if (sx === ex) {
    // Both leave the same way: go past the farther one, then come back.
    const x = sx > 0 ? Math.max(out1.x, out2.x) : Math.min(out1.x, out2.x);
    return [start, { x, y: start.y }, { x, y: end.y }, end];
  }
  // Back to back: step out of both, cross over half way between them.
  const mid = (start.y + end.y) / 2;
  return [start, out1, { x: out1.x, y: mid }, { x: out2.x, y: mid }, out2, end];
}

/** `start` leaves horizontally, `end` vertically. */
function crossAxis(
  start: Point,
  startDir: Point,
  end: Point,
  endDir: Point,
  stub: number,
): Point[] {
  const corner = { x: end.x, y: start.y };
  const ahead = (corner.x - start.x) * startDir.x >= 0 && (corner.y - end.y) * endDir.y >= 0;
  if (ahead) return [start, corner, end];
  const out1 = add(start, startDir, stub);
  const out2 = add(end, endDir, stub);
  return [start, out1, { x: out1.x, y: out2.y }, out2, end];
}

/**
 * Orthogonal route from `start` to `end`: the path leaves `start` along `startDir` and reaches
 * `end` coming from `endDir` (both unit, horizontal or vertical, pointing away from their end).
 */
export function elbowPoints(
  start: Point,
  startDir: Point,
  end: Point,
  endDir: Point,
  stub = ELBOW_STUB,
): Point[] {
  const sh = horizontal(startDir);
  const eh = horizontal(endDir);
  const axis = (d: Point, h: boolean): Point =>
    h ? { x: Math.sign(d.x) || 1, y: 0 } : { x: 0, y: Math.sign(d.y) || 1 };
  const sd = axis(startDir, sh);
  const ed = axis(endDir, eh);
  let points: Point[];
  if (sh && eh) points = sameAxis(start, sd, end, ed, stub);
  else if (!sh && !eh)
    points = sameAxis(flip(start), flip(sd), flip(end), flip(ed), stub).map(flip);
  else if (sh) points = crossAxis(start, sd, end, ed, stub);
  else {
    points = crossAxis(end, ed, start, sd, stub).reverse();
  }
  return simplify(points);
}

function pathOf(points: readonly Point[]): string {
  return points.map((p, i) => `${i === 0 ? "M" : "L"}${round(p.x)} ${round(p.y)}`).join(" ");
}

const round = (value: number) => Math.round(value * 100) / 100;

function unitBetween(from: Point, to: Point): Point {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return length === 0
    ? { x: 1, y: 0 }
    : { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

/** The point half way along a polyline. */
function halfway(points: readonly Point[]): Point {
  const lengths = points.slice(1).map((p, i) => {
    const q = points[i] as Point;
    return Math.hypot(p.x - q.x, p.y - q.y);
  });
  let rest = lengths.reduce((sum, value) => sum + value, 0) / 2;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i] ?? 0;
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    if (rest <= length && length > 0) {
      return { x: a.x + ((b.x - a.x) * rest) / length, y: a.y + ((b.y - a.y) * rest) / length };
    }
    rest -= length;
  }
  return points[0] ?? { x: 0, y: 0 };
}

function bezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

/** The route of a connector between its resolved ends, in the given style. */
export function routeConnector(
  style: ConnectorStyle,
  start: Pick<ResolvedEnd, "point" | "direction">,
  end: Pick<ResolvedEnd, "point" | "direction">,
): Route {
  const s = start.point;
  const e = end.point;
  if (style === "curved") {
    const reach = Math.max(40, Math.hypot(e.x - s.x, e.y - s.y) * 0.4);
    const c1 = add(s, start.direction, reach);
    const c2 = add(e, end.direction, reach);
    const points = Array.from({ length: 25 }, (_, i) => bezier(s, c1, c2, e, i / 24));
    return {
      d: `M${round(s.x)} ${round(s.y)} C${round(c1.x)} ${round(c1.y)} ${round(c2.x)} ${round(c2.y)} ${round(e.x)} ${round(e.y)}`,
      points,
      label: bezier(s, c1, c2, e, 0.5),
      startTip: unitBetween(c1, s),
      endTip: unitBetween(c2, e),
    };
  }
  const points = style === "elbow" ? elbowPoints(s, start.direction, e, end.direction) : [s, e];
  const last = points.length - 1;
  return {
    d: pathOf(points),
    points,
    label: halfway(points),
    startTip: unitBetween(points[1] ?? e, s),
    endTip: unitBetween(points[last - 1] ?? s, e),
  };
}

/** Distance from a point to the route (its polyline). */
export function distanceToRoute(route: Pick<Route, "points">, point: Point): number {
  let best = Infinity;
  const { points } = route;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as Point;
    const b = points[i] as Point;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = dx * dx + dy * dy;
    const t =
      length === 0
        ? 0
        : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length));
    best = Math.min(best, Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t)));
  }
  if (points.length === 1 && points[0])
    best = Math.hypot(point.x - points[0].x, point.y - points[0].y);
  return best;
}

/** The route of a connector node as drawn now, read from its board's nodes map. */
export function connectorRouteIn(nodes: Y.Map<unknown>, connector: Y.Map<unknown>): Route | null {
  const ends = connectorEndsIn(nodes, connector);
  return ends ? routeConnector(ends.view.style, ends.start, ends.end) : null;
}

/**
 * Board units around a connector line that still hit it, for a camera zoom: 14 board units, kept
 * between 8 and 14 screen pixels so it neither vanishes zoomed out nor grows zoomed in.
 */
export const connectorSlop = (zoom: number) => Math.min(Math.max(14, 8 / zoom), 14 / zoom);

/** The topmost node under `point` a connector end can attach to (not `exclude`), or null. */
export function attachableAt(
  nodes: readonly BoardNode[],
  point: Point,
  exclude?: string,
): BoardNode | null {
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index];
    if (!node || node.id === exclude || !isAttachableType(node.box.type)) continue;
    if (containsPoint(node.box, point)) return node;
  }
  return null;
}
