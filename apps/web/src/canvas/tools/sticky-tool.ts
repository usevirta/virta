import { createSticky, STICKY_SIZE } from "@virta/schema/ops";
import type { Point } from "../coords";
import type { BoardId, ProjectDocAccessor, StickyNode } from "@virta/schema";

/** The rectangle of a sticky placed with a click: default size, centered on the pointer. */
export function stickyRectAt(point: Point): { x: number; y: number; w: number; h: number } {
  return {
    x: Math.round(point.x - STICKY_SIZE.w / 2),
    y: Math.round(point.y - STICKY_SIZE.h / 2),
    w: STICKY_SIZE.w,
    h: STICKY_SIZE.h,
  };
}

/**
 * The sticky tool (N): a click on the board adds a yellow sticky there, authored by this user,
 * in one undoable step. The caller selects it and opens its text editor, as the mock does.
 */
export function placeSticky(
  project: ProjectDocAccessor,
  boardId: BoardId,
  point: Point,
  author: string | null,
): StickyNode {
  return createSticky(project, boardId, { ...stickyRectAt(point), author });
}
