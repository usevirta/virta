import { createText, TEXT_LINE_HEIGHT, TEXT_WIDTH } from "@virta/schema/ops";
import type { Point } from "../coords";
import type { BoardId, ProjectDocAccessor, TextNode } from "@virta/schema";

const MIN_FONT = 24;
const MAX_FONT = 160;

/** Font size of new text: 24px on screen at the current zoom, within 24 and 160 board units. */
export function textFontSize(zoom: number): number {
  return Math.round(Math.min(MAX_FONT, Math.max(MIN_FONT, MIN_FONT / zoom)));
}

/**
 * The text tool (T): a click adds an empty text node whose first line starts at the pointer.
 * The caller opens its editor; a text left empty is removed when the edit ends.
 */
export function placeText(
  project: ProjectDocAccessor,
  boardId: BoardId,
  point: Point,
  zoom: number,
): TextNode {
  const fontSize = textFontSize(zoom);
  const h = Math.round(fontSize * TEXT_LINE_HEIGHT);
  return createText(project, boardId, {
    x: Math.round(point.x),
    y: Math.round(point.y - h / 2),
    w: TEXT_WIDTH,
    h,
    fontSize,
  });
}
