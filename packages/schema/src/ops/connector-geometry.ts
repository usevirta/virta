import * as Y from "yjs";
import { z } from "zod";
import { ConnectorAnchor, ConnectorNode } from "../doc/nodes";
import { centerOf, readNodeBox, rotatePoint, type HitBox, type Point } from "./geometry";

/*
 * Where the ends of a connector are drawn (03 · Node types). An end is free (`{ x, y }` on the
 * board) or attached with a nodeId and local anchor. It follows the live outline of the target.
 * Its `x`/`y` keep the last position written, which
 * is where the end stays when the node is gone. A node deleted by a peer while this end was being
 * attached therefore reads as a free end at that position (read-time repair, nothing is written).
 */

export const CONNECTOR_STYLES = ["straight", "elbow", "curved"] as const;
export type ConnectorStyle = (typeof CONNECTOR_STYLES)[number];
export const CONNECTOR_CAPS = ConnectorNode.shape.endCap.options;
export type ConnectorCap = (typeof CONNECTOR_CAPS)[number];

export const DEFAULT_CONNECTOR_STROKE = "#4B5563";
/** Space left between an attached end and the outline of its node, in board units. */
export const CONNECTOR_GAP = 5;

export type Anchor = z.infer<typeof ConnectorAnchor>;
export type ConnectorBox = HitBox & { shape?: string | undefined; radius?: number | undefined };
export type ConnectorEnd = {
  nodeId?: string | undefined;
  anchor?: Anchor | undefined;
  x: number;
  y: number;
};

const Finite = z.number().refine(Number.isFinite);
const End = z.object({
  nodeId: z.string().min(1).optional().catch(undefined),
  anchor: ConnectorAnchor.optional().catch(undefined),
  x: Finite,
  y: Finite,
});
const Style = z.enum(CONNECTOR_STYLES).catch("straight");
const Cap = z.enum(CONNECTOR_CAPS);
const Stroke = z.string().max(200).catch(DEFAULT_CONNECTOR_STROKE);
const Dashed = z.boolean().catch(false);

/** The fields of a connector that place and paint it, as a peer stored them (repaired on read). */
export type ConnectorView = {
  start: ConnectorEnd;
  end: ConnectorEnd;
  style: ConnectorStyle;
  startCap: ConnectorCap;
  endCap: ConnectorCap;
  stroke: string;
  dashed: boolean;
  labelPosition?: number | undefined;
  bend?: ConnectorNode["bend"];
  elbow?: ConnectorNode["elbow"];
  proposalId?: string | undefined;
};

/** A stored end, or null when a peer wrote it badly (the connector is then not drawn). */
export function readConnectorEnd(value: unknown): ConnectorEnd | null {
  const parsed = End.safeParse(value);
  if (!parsed.success) return null;
  const { nodeId, anchor, x, y } = parsed.data;
  return nodeId === undefined ? { x, y } : { nodeId, x, y, ...(anchor && { anchor }) };
}

/**
 * The connector fields of a node map; null when it is not a connector or has no valid ends. Both
 * ends on the same node (two peers attaching at once) would meet in one point: both then read as
 * free ends at their stored positions, without writing (the next move writes them free).
 */
export function readConnectorView(node: Y.Map<unknown>): ConnectorView | null {
  if (node.get("type") !== "connector") return null;
  let start = readConnectorEnd(node.get("start"));
  let end = readConnectorEnd(node.get("end"));
  if (!start || !end) return null;
  if (start.nodeId !== undefined && start.nodeId === end.nodeId) {
    start = { x: start.x, y: start.y };
    end = { x: end.x, y: end.y };
  }
  return {
    start,
    end,
    style: Style.parse(node.get("style")),
    startCap: Cap.catch("none").parse(node.get("startCap")),
    endCap: Cap.catch("arrow").parse(node.get("endCap")),
    stroke: Stroke.parse(node.get("stroke")),
    proposalId: z.string().optional().catch(undefined).parse(node.get("proposalId")),
    labelPosition: ConnectorNode.shape.labelPosition.safeParse(node.get("labelPosition")).data,
    bend: ConnectorNode.shape.bend.safeParse(node.get("bend")).data,
    elbow: ConnectorNode.shape.elbow.safeParse(node.get("elbow")).data,
    dashed: Dashed.parse(node.get("dashed")),
  };
}

export type Side = "left" | "right" | "top" | "bottom";

/** Where an end is drawn: the point, the unit direction the line leaves it in, its node's box. */
export type ResolvedEnd = { point: Point; direction: Point; box: ConnectorBox | null };

const NORMALS: Record<Side, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  top: { x: 0, y: -1 },
  bottom: { x: 0, y: 1 },
};

/** `point` in the unrotated frame of `box` (rotation undone around its center). */
const toLocal = (box: HitBox, point: Point) => rotatePoint(point, centerOf(box), -box.rotation);
const toBoard = (box: HitBox, point: Point) => rotatePoint(point, centerOf(box), box.rotation);
const rotateVector = (vector: Point, degrees: number) =>
  rotatePoint(vector, { x: 0, y: 0 }, degrees);

/** The side of the box the ray from its center toward `toward` leaves through. */
export function sideToward(box: HitBox, toward: Point): Side {
  const center = centerOf(box);
  const local = toLocal(box, toward);
  const dx = local.x - center.x;
  const dy = local.y - center.y;
  // Compare against the box's proportions, so the side is the one the ray actually crosses.
  const horizontal = Math.abs(dx) * Math.max(box.h, 1) >= Math.abs(dy) * Math.max(box.w, 1);
  if (horizontal) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "bottom" : "top";
}

/**
 * Where the ray from the center of `box` toward `toward` crosses the box grown by `gap` on every
 * side (rotation included). The center itself when `toward` is the center.
 */
export function boundaryPoint(box: HitBox, toward: Point, gap = 0): Point {
  const center = centerOf(box);
  const local = toLocal(box, toward);
  const dx = local.x - center.x;
  const dy = local.y - center.y;
  if (dx === 0 && dy === 0) return center;
  const halfW = box.w / 2 + gap;
  const halfH = box.h / 2 + gap;
  const scale = Math.min(
    dx === 0 ? Infinity : halfW / Math.abs(dx),
    dy === 0 ? Infinity : halfH / Math.abs(dy),
  );
  return toBoard(box, { x: center.x + dx * scale, y: center.y + dy * scale });
}

/** The middle of one side of `box`, pushed out by `gap` (rotation included). */
export function sideMidpoint(box: HitBox, side: Side, gap = 0): Point {
  const center = centerOf(box);
  const normal = NORMALS[side];
  return toBoard(box, {
    x: center.x + normal.x * (box.w / 2 + gap),
    y: center.y + normal.y * (box.h / 2 + gap),
  });
}

/** The axis direction (unit, horizontal or vertical) that points the most from `from` to `to`. */
export function axisToward(from: Point, to: Point): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return { x: dx < 0 ? -1 : 1, y: 0 };
  return { x: 0, y: dy < 0 ? -1 : 1 };
}

function unit(from: Point, to: Point): Point {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return length === 0
    ? { x: 1, y: 0 }
    : { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

/** Intersect a centre ray with the actual outline in local coordinates.
 * u and v are measured in half widths and half heights, with the origin at the centre.
 * The gradient of each outline gives the outward normal in board units. */
function outline(box: ConnectorBox, u: number, v: number) {
  const w = Math.max(box.w / 2, 1e-6);
  const h = Math.max(box.h / 2, 1e-6);
  if (!u && !v) u = 1;
  let divisor = Math.max(Math.abs(u), Math.abs(v));
  let normal: Point =
    Math.abs(u) >= Math.abs(v) ? { x: Math.sign(u), y: 0 } : { x: 0, y: Math.sign(v) };
  if (box.shape === "ellipse") {
    divisor = Math.hypot(u, v);
    normal = { x: u / w, y: v / h };
  } else if (box.shape === "diamond") {
    divisor = Math.abs(u) + Math.abs(v);
    normal = { x: Math.sign(u) / w, y: Math.sign(v) / h };
  } else if (box.shape === "triangle") {
    divisor = Math.max(v, 2 * Math.abs(u) - v);
    normal = divisor === v ? NORMALS.bottom : { x: (2 * Math.sign(u)) / w, y: -1 / h };
  } else if (box.shape === "rect") {
    const r = Math.min(box.radius ?? 18, w, h);
    const x = (Math.abs(u) * w) / divisor,
      y = (Math.abs(v) * h) / divisor;
    const cx = w - r,
      cy = h - r;
    if (x > cx && y > cy) {
      // Solve |t * ray - cornerCentre|² = radius² for the outer intersection.
      const a = x * x + y * y,
        b = x * cx + y * cy;
      const t = (b + Math.sqrt(Math.max(0, b * b - a * (cx * cx + cy * cy - r * r)))) / a;
      divisor /= t;
      normal = { x: Math.sign(u) * (t * x - cx), y: Math.sign(v) * (t * y - cy) };
    }
  }
  return {
    x: (1 + u / divisor) / 2,
    y: (1 + v / divisor) / 2,
    normal: unit({ x: 0, y: 0 }, normal),
  };
}

export function projectAnchor(box: ConnectorBox, toward: Point): Point {
  const p = toLocal(box, toward);
  const { x, y } = outline(
    box,
    box.w ? (2 * (p.x - box.x)) / box.w - 1 : 0,
    box.h ? (2 * (p.y - box.y)) / box.h - 1 : 0,
  );
  return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
}

/** Re-project on resize (including round corners), then rotate the normal and the point together. */
export function resolveAnchor(box: ConnectorBox, anchor: Anchor, gap = CONNECTOR_GAP): ResolvedEnd {
  const ray =
    typeof anchor === "string" ? NORMALS[anchor] : { x: anchor.x * 2 - 1, y: anchor.y * 2 - 1 };
  const { x, y, normal } = outline(box, ray.x, ray.y);
  return {
    box,
    direction: rotateVector(normal, box.rotation),
    point: toBoard(box, {
      x: box.x + x * box.w + gap * normal.x,
      y: box.y + y * box.h + gap * normal.y,
    }),
  };
}

/** Older ends without anchors keep facing the other node dynamically. */
export function resolveConnectorEnds(
  view: Pick<ConnectorView, "start" | "end" | "style">,
  boxOf: (nodeId: string) => ConnectorBox | null,
  gap = CONNECTOR_GAP,
): { start: ResolvedEnd; end: ResolvedEnd } {
  // Both ends on one node would meet in a point: both are then drawn free.
  const same = view.start.nodeId !== undefined && view.start.nodeId === view.end.nodeId;
  const startBox = view.start.nodeId === undefined || same ? null : boxOf(view.start.nodeId);
  const endBox = view.end.nodeId === undefined || same ? null : boxOf(view.end.nodeId);
  const startRef = startBox ? centerOf(startBox) : { x: view.start.x, y: view.start.y };
  const endRef = endBox ? centerOf(endBox) : { x: view.end.x, y: view.end.y };
  const resolve = (end: ConnectorEnd, box: ConnectorBox | null, other: Point): ResolvedEnd => {
    if (!box) {
      const point = { x: end.x, y: end.y };
      return {
        point,
        direction: view.style === "straight" ? unit(point, other) : axisToward(point, other),
        box: null,
      };
    }
    const anchor =
      end.anchor ?? (view.style === "elbow" ? sideToward(box, other) : projectAnchor(box, other));
    return resolveAnchor(box, anchor, gap);
  };
  return {
    start: resolve(view.start, startBox, endRef),
    end: resolve(view.end, endBox, startRef),
  };
}

/**
 * The box of a node a connector end can attach to, read from the board's nodes map: any node
 * with a valid box except connectors and groups.
 */
export function attachableBox(nodes: Y.Map<unknown>, nodeId: string): ConnectorBox | null {
  const node: unknown = nodes.get(nodeId);
  if (!(node instanceof Y.Map)) return null;
  const box = readNodeBox(node as Y.Map<unknown>);
  if (!box || !ATTACHABLE.has(box.type)) return null;
  return box;
}

const ATTACHABLE: ReadonlySet<string> = new Set([
  "frame",
  "section",
  "sticky",
  "text",
  "shape",
  "freehand",
  "image",
]);

/** Whether a node of this type can hold a connector end. */
export const isAttachableType = (type: unknown): boolean =>
  typeof type === "string" && ATTACHABLE.has(type);

/** The resolved ends of a connector node in its board's nodes map; null when it is not drawable. */
export function connectorEndsIn(
  nodes: Y.Map<unknown>,
  connector: Y.Map<unknown>,
): { view: ConnectorView; start: ResolvedEnd; end: ResolvedEnd } | null {
  const view = readConnectorView(connector);
  if (!view) return null;
  return { view, ...resolveConnectorEnds(view, (id) => attachableBox(nodes, id)) };
}
