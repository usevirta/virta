import { transact, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { adoptIntoSections, moveNodes, resizeNode, rotateNode } from "@virta/schema/ops";
import type { Geometry, GeometryMap } from "./transform";

const round = (value: number) => Math.round(value * 100) / 100;

/** Rotation folded into (-180, 180]. */
export function normalizeRotation(degrees: number): number {
  const folded = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return round(folded === -180 ? 180 : folded);
}

function changed(a: Geometry, b: Geometry): boolean {
  return a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h;
}

/**
 * Writes the result of a resize or rotate gesture: every node that changed, in one transaction so
 * the gesture is one undo step. Locked nodes refuse the write inside node-ops.
 */
export function commitGeometry(
  project: ProjectDocAccessor,
  boardId: BoardId,
  next: GeometryMap,
  original: GeometryMap,
): void {
  transact(project.doc, "user", () => {
    for (const [id, geometry] of next) {
      const before = original.get(id);
      if (!before) continue;
      const nodeId = id as NodeId;
      if (changed(before, geometry)) {
        resizeNode(project, boardId, nodeId, {
          x: round(geometry.x),
          y: round(geometry.y),
          w: round(geometry.w),
          h: round(geometry.h),
        });
      }
      if (before.rotation !== geometry.rotation) {
        rotateNode(project, boardId, nodeId, normalizeRotation(geometry.rotation));
      }
    }
  });
}

/**
 * Writes a move gesture (also the arrow keys): one transaction, descendants follow. The moved
 * nodes then join the section they land in, or leave the one they left (section-ops).
 */
export function commitMove(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  dx: number,
  dy: number,
): void {
  if (ids.length === 0 || (dx === 0 && dy === 0)) return;
  transact(project.doc, "user", () => {
    moveNodes(project, boardId, ids, dx, dy);
    adoptIntoSections(project, boardId, ids);
  });
}
