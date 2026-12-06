import { createSection, SECTION_SIZE } from "@virta/schema/ops";
import { shapeToolRect, SHAPE_DRAG_THRESHOLD } from "./shape-tool";
import type { Point } from "../coords";
import type { BoardId, ProjectDocAccessor, SectionNode } from "@virta/schema";

type Rect = { x: number; y: number; w: number; h: number };

/**
 * The rectangle a section-tool gesture draws, in board units: a drag spans its two corners (Shift
 * keeps a square); a click makes a section of the default size centered on it (mock: 1200 x 800).
 */
export function sectionToolRect(input: {
  start: Point;
  end: Point;
  zoom: number;
  square?: boolean;
}): Rect {
  const { start, end, zoom } = input;
  if (Math.hypot(end.x - start.x, end.y - start.y) * zoom < SHAPE_DRAG_THRESHOLD) {
    return {
      x: Math.round(start.x - SECTION_SIZE.w / 2),
      y: Math.round(start.y - SECTION_SIZE.h / 2),
      w: SECTION_SIZE.w,
      h: SECTION_SIZE.h,
    };
  }
  return shapeToolRect(input);
}

/**
 * The default name of a new section: `format(N)` ("Section N"), N one past the highest number
 * already used that way on the board, so a deleted section never leaves a duplicate behind.
 */
export function nextSectionName(
  project: ProjectDocAccessor,
  boardId: BoardId,
  format: (n: number) => string,
): string {
  const nodes = project.boards.at(boardId)?.record("nodes");
  let highest = 0;
  for (const id of nodes?.ids() ?? []) {
    const node = nodes?.at(id)?.y;
    const name: unknown = node?.get("name");
    if (node?.get("type") !== "section" || typeof name !== "string") continue;
    const match = /(\d+)\s*$/.exec(name);
    const n = match ? Number(match[1]) : 0;
    if (n > highest && name === format(n)) highest = n;
  }
  return format(highest + 1);
}

/** The section tool (S): adds the section drawn, adopting the nodes it covers, in one step. */
export function placeSection(
  project: ProjectDocAccessor,
  boardId: BoardId,
  rect: Rect,
  name: string,
): SectionNode {
  return createSection(project, boardId, { ...rect, name });
}
