import {
  centerOf,
  projectAnchor,
  resolveAnchor,
  sideToward,
  isAttachableType,
  type ConnectorEnd,
  type BoardNode,
} from "@virta/schema/ops";
import { containsPoint } from "../selection/hit-test";
import type { Point } from "../coords";

export {
  boundaryPoint,
  resolveConnectorEnds,
  sideMidpoint,
  sideToward,
  connectorRouteIn,
  routeConnector,
  distanceToRoute,
  simplify,
  elbowPoints,
  ELBOW_STUB,
  type Route,
} from "@virta/schema/ops";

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
  zoom = 1,
): BoardNode | null {
  for (let index = nodes.length - 1; index >= 0; index--) {
    const node = nodes[index];
    if (!node || node.id === exclude || !isAttachableType(node.box.type)) continue;
    const box = node.box;
    const slop = 18 / zoom;
    if (!containsPoint(box, point, slop)) continue;
    const edge = resolveAnchor(box, projectAnchor(box, point), 0).point;
    const c = centerOf(box);
    const inside =
      Math.hypot(point.x - c.x, point.y - c.y) <= Math.hypot(edge.x - c.x, edge.y - c.y);
    // A section covers the whole working area. Only its perimeter attracts endpoints.
    if (
      (inside && box.type !== "section") ||
      Math.hypot(edge.x - point.x, edge.y - point.y) <= slop
    )
      return node;
  }
  return null;
}

export const SIDES = ["top", "right", "bottom", "left"] as const;

/** Deep inside a target, face the other end. Near the outline, honour the pointer. */
export function bindAt(
  node: BoardNode | null,
  point: Point,
  other: Point,
  alt = false,
): ConnectorEnd {
  if (!node) return point;
  const { box, id } = node;
  const center = centerOf(box);
  const projected = projectAnchor(box, point);
  const edge = resolveAnchor(box, projected, 0).point;
  const radius = Math.hypot(edge.x - center.x, edge.y - center.y);
  const distance = Math.hypot(point.x - center.x, point.y - center.y);
  const anchor = alt
    ? distance < 1e-6
      ? projectAnchor(box, other)
      : projected
    : sideToward(box, distance < radius * 0.55 ? other : point);
  return { ...point, nodeId: id, anchor };
}
