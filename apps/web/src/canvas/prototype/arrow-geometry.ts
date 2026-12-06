import { boardToScreen, type Camera, type Point, type Rect } from "../coords";
import type { VidRect } from "@virta/runtime/protocol";

/*
 * Geometry of the prototype arrows (06 · Flows): a curve from the source element to the nearest
 * edge of the destination frame, as in the mock (prototype.js `computeGeom` and `draw`).
 */

/** A frame on the board: its box and rotation in degrees around the box center. */
export type FrameBox = Rect & { rotation: number };

export type Edge = "left" | "right" | "top" | "bottom";

export type Arrow = {
  start: Point;
  end: Point;
  /** Bezier control points. */
  c1: Point;
  c2: Point;
  /** The destination edge the arrow lands on. */
  edge: Edge;
  /** SVG path data of the curve and of the open arrow head. */
  path: string;
  head: string;
  /** The middle of the curve, where its label goes. */
  mid: Point;
};

/** The curve leaves its source straight for at least this long (pixels). */
const MIN_PULL = 50;
/** Arrow heads land at least this far from the ends of the edge, so they never sit on a corner. */
const EDGE_INSET = 24;
const HEAD_LENGTH = 9;
const HEAD_HALF_WIDTH = 5.5;

/**
 * Where an element of a frame sits on the board. `rect` is in frame document pixels, which are
 * board units (frames render at 1:1); a rotated frame turns the element around the frame center.
 */
export function elementRectOnBoard(frame: FrameBox, rect: VidRect): Rect {
  const x = frame.x + rect.x;
  const y = frame.y + rect.y;
  if (frame.rotation === 0) return { x, y, w: rect.width, h: rect.height };
  const angle = (frame.rotation * Math.PI) / 180;
  const cx = frame.x + frame.w / 2;
  const cy = frame.y + frame.h / 2;
  const dx = x + rect.width / 2 - cx;
  const dy = y + rect.height / 2 - cy;
  const center = {
    x: cx + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: cy + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
  return {
    x: center.x - rect.width / 2,
    y: center.y - rect.height / 2,
    w: rect.width,
    h: rect.height,
  };
}

/** A rectangle in screen coordinates. */
export function rectToScreen(rect: Rect, camera: Camera): Rect {
  const at = boardToScreen(rect, camera);
  return { x: at.x, y: at.y, w: rect.w * camera.zoom, h: rect.h * camera.zoom };
}

const center = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });

/** How far `value` lies outside `[from, to]` (0 inside). */
const gap = (value: number, from: number, to: number) => Math.max(from - value, value - to, 0);

/**
 * The edge of `target` the arrow from `source` lands on: a side edge when the source center is
 * farther from the target horizontally than vertically, otherwise the top or bottom edge.
 */
export function nearestEdge(source: Rect, target: Rect): Edge {
  const from = center(source);
  const to = center(target);
  const gx = gap(from.x, target.x, target.x + target.w);
  const gy = gap(from.y, target.y, target.y + target.h);
  if (gx >= gy) return from.x <= to.x ? "left" : "right";
  return from.y <= to.y ? "top" : "bottom";
}

const clamp = (value: number, from: number, to: number) =>
  from > to ? (from + to) / 2 : Math.min(Math.max(value, from), to);

/** Unit vector pointing into the target across `edge`. */
const INTO: Record<Edge, Point> = {
  left: { x: 1, y: 0 },
  right: { x: -1, y: 0 },
  top: { x: 0, y: 1 },
  bottom: { x: 0, y: -1 },
};

const round = (value: number) => Math.round(value * 100) / 100;
const pt = (point: Point) => `${round(point.x)} ${round(point.y)}`;

/**
 * The arrow from a source element to the nearest edge of the destination frame, both rectangles in
 * the same coordinates (screen pixels for drawing). It leaves the side of the element that faces
 * the edge and lands on the point of the edge nearest to the element.
 */
export function flowArrow(source: Rect, target: Rect): Arrow {
  const edge = nearestEdge(source, target);
  const from = center(source);
  const inset = (length: number) => Math.min(EDGE_INSET, length / 2);
  const horizontal = edge === "left" || edge === "right";
  const start: Point = horizontal
    ? { x: edge === "left" ? source.x + source.w : source.x, y: from.y }
    : { x: from.x, y: edge === "top" ? source.y + source.h : source.y };
  const end: Point = horizontal
    ? {
        x: edge === "left" ? target.x : target.x + target.w,
        y: clamp(from.y, target.y + inset(target.h), target.y + target.h - inset(target.h)),
      }
    : {
        x: clamp(from.x, target.x + inset(target.w), target.x + target.w - inset(target.w)),
        y: edge === "top" ? target.y : target.y + target.h,
      };
  const into = INTO[edge];
  const along = horizontal ? Math.abs(end.x - start.x) : Math.abs(end.y - start.y);
  const pull = Math.max(MIN_PULL, along * 0.45);
  const c1 = { x: start.x + into.x * pull, y: start.y + into.y * pull };
  const c2 = { x: end.x - into.x * pull, y: end.y - into.y * pull };
  const back = { x: end.x - into.x * HEAD_LENGTH, y: end.y - into.y * HEAD_LENGTH };
  const side = { x: into.y * HEAD_HALF_WIDTH, y: into.x * HEAD_HALF_WIDTH };
  return {
    start,
    end,
    c1,
    c2,
    edge,
    path: `M${pt(start)} C${pt(c1)} ${pt(c2)} ${pt(end)}`,
    head: `M${pt({ x: back.x - side.x, y: back.y - side.y })} L${pt(end)} L${pt({ x: back.x + side.x, y: back.y + side.y })}`,
    mid: {
      x: (start.x + 3 * c1.x + 3 * c2.x + end.x) / 8,
      y: (start.y + 3 * c1.y + 3 * c2.y + end.y) / 8,
    },
  };
}

/**
 * Where an arrow starts when the element's rect is not known (the frame never rendered live in
 * this session): a point on the side of the source frame that faces the destination.
 */
export function frameAnchor(frame: Rect, target: Rect): Rect {
  const edge = nearestEdge(frame, target);
  const y = frame.y + Math.min(120, frame.h / 3);
  const x = frame.x + frame.w / 2;
  if (edge === "left") return { x: frame.x + frame.w, y, w: 0, h: 0 };
  if (edge === "right") return { x: frame.x, y, w: 0, h: 0 };
  if (edge === "top") return { x, y: frame.y + frame.h, w: 0, h: 0 };
  return { x, y: frame.y, w: 0, h: 0 };
}

/** One arrow ready to draw, in screen coordinates. */
export type ArrowLayout = {
  flowId: string;
  arrow: Arrow;
  /** The source element's box; null when it is not known. */
  hot: Rect | null;
  /** The frame reported its elements and the source element is not among them. */
  broken: boolean;
};

type ArrowFlow = { id: string; from: { frameId: string; vid: string }; to: object };

/**
 * Lays out the arrows of a board: from the element's last known rect (`rectsOf`, the runtime map
 * of its frame), or from the side of the source frame while none is known. Flows whose source or
 * destination frame is missing, and the special actions (back, close overlay, URL), get none.
 */
export function layoutArrows(
  flows: readonly ArrowFlow[],
  frames: ReadonlyMap<string, FrameBox>,
  rectsOf: (frameId: string) => Readonly<Record<string, readonly VidRect[]>> | undefined,
  camera: Camera,
): ArrowLayout[] {
  const layouts: ArrowLayout[] = [];
  for (const flow of flows) {
    const source = frames.get(flow.from.frameId);
    const targetId = "frameId" in flow.to ? flow.to.frameId : undefined;
    const target = typeof targetId === "string" ? frames.get(targetId) : undefined;
    if (!source || !target) continue;
    const to = rectToScreen(target, camera);
    const rects = rectsOf(flow.from.frameId);
    const rect = rects?.[flow.from.vid]?.[0];
    const hot = rect ? rectToScreen(elementRectOnBoard(source, rect), camera) : null;
    layouts.push({
      flowId: flow.id,
      arrow: flowArrow(hot ?? frameAnchor(rectToScreen(source, camera), to), to),
      hot,
      broken: rects !== undefined && !rect,
    });
  }
  return layouts;
}
