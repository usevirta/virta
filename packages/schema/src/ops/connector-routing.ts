import {
  connectorEndsIn,
  type ConnectorCap,
  type ConnectorStyle,
  type ConnectorView,
  type ResolvedEnd,
} from "./connector-geometry";
import { boundsOf, type Point, type Rect } from "./geometry";
import type * as Y from "yjs";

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
  /** Where the label sits: at the chosen fraction of path length. */
  label: Point;
  /** Bend point or midpoint of the editable orthogonal segment. */
  handle?: Point;
  axis?: "x" | "y";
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

/** The point at a fraction of polyline length. */
function along(points: readonly Point[], fraction: number): Point {
  const lengths = points.slice(1).map((p, i) => {
    const q = points[i] as Point;
    return Math.hypot(p.x - q.x, p.y - q.y);
  });
  let rest = lengths.reduce((sum, value) => sum + value, 0) * fraction;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i] ?? 0;
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    if (rest <= length && length > 0) {
      return { x: a.x + ((b.x - a.x) * rest) / length, y: a.y + ((b.y - a.y) * rest) / length };
    }
    rest -= length;
  }
  return points.at(-1) ?? { x: 0, y: 0 };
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

type Terminal = Pick<ResolvedEnd, "point" | "direction"> & Partial<Pick<ResolvedEnd, "box">>;
type Options = Pick<ConnectorView, "elbow" | "bend" | "labelPosition">;
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const lengthOf = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// A short normal lead lets a rotated side join the board-aligned part of the route.
function lead(end: Terminal, stub: number) {
  const d = end.direction;
  if (!end.box) return add(end.point, d, stub);
  const r = boundsOf(end.box);
  const exit = (p: number, low: number, size: number, v: number) =>
    Math.abs(v) < 1e-8 ? Infinity : ((v > 0 ? low + size : low) - p) / v;
  const distance = Math.min(exit(end.point.x, r.x, r.w, d.x), exit(end.point.y, r.y, r.h, d.y));
  return add(end.point, d, Math.max(0, distance) + stub);
}

function crosses(a: Point, b: Point, r: Rect) {
  return (
    Math.max(a.x, b.x) > r.x &&
    Math.min(a.x, b.x) < r.x + r.w &&
    Math.max(a.y, b.y) > r.y &&
    Math.min(a.y, b.y) < r.y + r.h
  );
}

function middleSegment(points: Point[]) {
  const i = Math.max(0, Math.floor((points.length - 2) / 2));
  const a = points[i]!,
    b = points[i + 1] ?? a;
  return { handle: midpoint(a, b), axis: a.x === b.x ? ("x" as const) : ("y" as const) };
}

/** Check the simple route first. If it cuts either obstacle, try the corridors along
 * their outer edges. The number of candidates is independent of board size. */
function orthogonal(start: Terminal, end: Terminal, elbow: Options["elbow"]) {
  const s = start.point,
    e = end.point;
  const mid = midpoint(s, e);
  const boxes = [start, end].flatMap((t) => (t.box ? [boundsOf(t.box)] : []));
  const clear = (points: Point[]) =>
    points.every((p, i) => !i || !boxes.some((r) => crosses(points[i - 1]!, p, r)));
  const forward = (a: Point, b: Point, d: Point) => (b.x - a.x) * d.x + (b.y - a.y) * d.y > 0;
  const simple = elbowPoints(s, start.direction, e, end.direction);
  const axial = (t: Terminal) => Math.min(Math.abs(t.direction.x), Math.abs(t.direction.y)) < 1e-8;
  const valid =
    simple.length > 1 &&
    axial(start) &&
    axial(end) &&
    forward(s, simple[1]!, start.direction) &&
    forward(e, simple.at(-2)!, end.direction) &&
    clear(simple);
  if (!elbow && valid) return { points: simple, ...middleSegment(simple) };

  for (const stub of [ELBOW_STUB, 2]) {
    const a = lead(start, stub),
      b = lead(end, stub);
    if (
      (end.box && crosses(s, a, boundsOf(end.box))) ||
      (start.box && crosses(e, b, boundsOf(start.box)))
    )
      continue;
    const via = (axis: "x" | "y", value: number) => [
      a,
      { ...a, [axis]: value },
      { ...b, [axis]: value },
      b,
    ];
    const canUse = (path: Point[]) => {
      if (!clear(path)) return false;
      const clean = simplify([s, ...path, e]);
      return (
        clean.length > 1 &&
        forward(s, clean[1]!, start.direction) &&
        forward(e, clean.at(-2)!, end.direction)
      );
    };
    if (elbow) {
      const value = mid[elbow.axis] + elbow.offset;
      const path = via(elbow.axis, value);
      if (canUse(path))
        return {
          points: simplify([s, ...path, e]),
          axis: elbow.axis,
          handle: midpoint(path[1]!, path[2]!),
        };
      if (valid && stub === 2) break;
    }
    if (valid) continue;
    const candidates = [
      via("x", mid.x),
      via("y", mid.y),
      [a, { x: a.x, y: b.y }, b],
      [a, { x: b.x, y: a.y }, b],
      ...boxes.flatMap((r) => [
        via("x", r.x - stub),
        via("x", r.x + r.w + stub),
        via("y", r.y - stub),
        via("y", r.y + r.h + stub),
      ]),
    ];
    const cost = (path: Point[]) =>
      path.reduce((sum, p, i) => (i ? sum + lengthOf(p, path[i - 1]!) : sum), 0);
    const best = candidates.filter(canUse).sort((p, q) => cost(p) - cost(q))[0];
    if (best) {
      const points = simplify([s, ...best, e]);
      return { points, ...middleSegment(points) };
    }
  }
  return { points: simple, ...middleSegment(simple) };
}

type Cubic = [Point, Point, Point, Point];
const pair = (p: Point) => `${round(p.x)} ${round(p.y)}`;
function curve(start: Terminal, end: Terminal, bend: Options["bend"]) {
  const s = start.point,
    e = end.point;
  const reach = lengthOf(s, e) * 0.4;
  const c1 = add(s, start.direction, reach),
    c2 = add(e, end.direction, reach);
  const automatic: Cubic = [s, c1, c2, e];
  // Aligned normals would otherwise leave a curved connector indistinguishable
  // from a straight one. Fade in a shallow bow as the chord approaches the normals.
  const tangent = unitBetween(s, e);
  const alignment = (d: Point) => Math.abs(tangent.x * d.y - tangent.y * d.x);
  const amount = Math.max(
    0,
    1 - 5 * Math.max(alignment(start.direction), alignment(end.direction)),
  );
  const bow = amount * Math.min(64, lengthOf(s, e) * 0.16);
  const offset = bend ?? (bow > 0 ? { x: tangent.y * bow, y: -tangent.x * bow } : null);
  const handle = offset ? add(midpoint(s, e), offset, 1) : bezier(...automatic, 0.5);
  const curves: Cubic[] = [automatic];
  if (offset) {
    // Two cubics meet at the handle with the same derivative. Both terminal normals survive.
    const length = Math.min(lengthOf(s, handle), lengthOf(handle, e)) / 3;
    curves[0] = [
      s,
      add(s, start.direction, lengthOf(s, handle) * 0.45),
      add(handle, tangent, -length),
      handle,
    ];
    curves.push([
      handle,
      add(handle, tangent, length),
      add(e, end.direction, lengthOf(e, handle) * 0.45),
      e,
    ]);
  }
  const points = [s];
  let d = `M${pair(s)}`;
  for (const segment of curves) {
    const [a, b, c, p] = segment;
    d += ` C${pair(b)} ${pair(c)} ${pair(p)}`;
    const steps = Math.min(
      1024,
      Math.max(24, Math.ceil(Math.sqrt((lengthOf(a, b) + lengthOf(b, c) + lengthOf(c, p)) * 6))),
    );
    for (let i = 1; i <= steps; i++) points.push(bezier(...segment, i / steps));
  }
  return { d, points, handle, startTip: unitBetween(c1, s), endTip: unitBetween(c2, e) };
}

export function routeConnector(
  style: ConnectorStyle,
  start: Terminal,
  end: Terminal,
  options: Options = {},
): Route {
  const fraction = options.labelPosition ?? 0.5;
  if (style === "curved") {
    const path = curve(start, end, options.bend);
    return { ...path, label: along(path.points, fraction) };
  }
  const path =
    style === "elbow"
      ? orthogonal(start, end, options.elbow)
      : { points: [start.point, end.point] };
  const { points } = path;
  return {
    ...path,
    d: pathOf(points),
    label: along(points, fraction),
    startTip: unitBetween(points[1] ?? end.point, start.point),
    endTip: unitBetween(points.at(-2) ?? start.point, end.point),
  };
}

/** Nearest point on the path, measured by arc length for label dragging. */
export function nearestOnRoute({ points }: Pick<Route, "points">, point: Point) {
  let distance = Infinity,
    total = 0,
    position = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!,
      b = points[i]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    const len = lengthOf(a, b);
    const t =
      len === 0
        ? 0
        : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (len * len)));
    const delta = Math.hypot(point.x - a.x - dx * t, point.y - a.y - dy * t);
    if (delta < distance) {
      distance = delta;
      position = total + t * len;
    }
    total += len;
  }
  if (points.length === 1) distance = lengthOf(point, points[0]!);
  return { distance, fraction: total ? position / total : 0.5 };
}
export function distanceToRoute(route: Pick<Route, "points">, point: Point) {
  return nearestOnRoute(route, point).distance;
}

export function connectorRouteIn(nodes: Y.Map<unknown>, connector: Y.Map<unknown>): Route | null {
  const ends = connectorEndsIn(nodes, connector);
  return ends ? routeConnector(ends.view.style, ends.start, ends.end, ends.view) : null;
}

export function routeBounds({ points }: Route): Rect {
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Cap paths in board coordinates. Keep the outside of a dot at the tip. */
export function connectorCapPath(cap: ConnectorCap, tip: Point, direction: Point) {
  if (cap === "none") return "";
  if (cap === "dot") {
    const center = add(tip, direction, -7);
    return `M${pair({ ...center, x: center.x - 7 })}a7 7 0 1 0 14 0a7 7 0 1 0 -14 0`;
  }
  const back = add(tip, direction, cap === "bar" ? 0 : -18);
  const normal = { x: -direction.y, y: direction.x };
  return `M${pair(add(back, normal, 11))} L${pair(tip)} L${pair(add(back, normal, -11))}${cap === "triangle" ? " Z" : ""}`;
}

/** Compact live geometry for board and wireframe readers, without sampled hit-test points. */
export function connectorSummary(nodes: Y.Map<unknown>, source: Y.Map<unknown>) {
  const ends = connectorEndsIn(nodes, source);
  if (!ends) return null;
  const { start, end, view } = ends;
  const route = routeConnector(view.style, start, end, view);
  return {
    ...view,
    start: start.box ? { ...view.start, ...start.point } : start.point,
    end: end.box ? { ...view.end, ...end.point } : end.point,
    path: route.d,
    labelPosition: view.labelPosition ?? 0.5,
    labelPoint: route.label,
  };
}
