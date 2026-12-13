import { createShape, setShapeSemantic, SHAPE_SIZE, type ShapeKind } from "@virta/schema/ops";
import { placeInSection } from "../containers/group-ops";
import type { Point } from "../coords";
import type { BoardId, ProjectDocAccessor, ShapeNode, WireframeBlock } from "@virta/schema";

/** A press that moves less than this (screen pixels) is a click, not a drag. */
export const SHAPE_DRAG_THRESHOLD = 4;

type Rect = { x: number; y: number; w: number; h: number };

/**
 * The rectangle a shape-tool gesture draws, in board units: a drag spans its two corners in any
 * direction (Shift keeps a square); a click makes a shape of the default size centered on it.
 */
export function shapeToolRect(input: {
  start: Point;
  end: Point;
  /** Camera zoom, to measure the drag in screen pixels. */
  zoom: number;
  square?: boolean;
}): Rect {
  const { start, end, zoom } = input;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.hypot(dx, dy) * zoom < SHAPE_DRAG_THRESHOLD) {
    return {
      x: Math.round(start.x - SHAPE_SIZE.w / 2),
      y: Math.round(start.y - SHAPE_SIZE.h / 2),
      w: SHAPE_SIZE.w,
      h: SHAPE_SIZE.h,
    };
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  const w = Math.max(1, Math.round(input.square ? side : Math.abs(dx)));
  const h = Math.max(1, Math.round(input.square ? side : Math.abs(dy)));
  return {
    x: Math.round(dx < 0 ? start.x - w : start.x),
    y: Math.round(dy < 0 ? start.y - h : start.y),
    w,
    h,
  };
}

/** The shape tools (R, O, D and triangle): adds the shape the gesture drew, in one undoable step. */
export function placeShape(
  project: ProjectDocAccessor,
  boardId: BoardId,
  shape: ShapeKind,
  rect: Rect,
): ShapeNode {
  return createShape(project, boardId, { ...rect, shape });
}

export const BLOCK_DRAG_TYPE = "application/x-virta-wireframe-block";

export function placeBlock(
  project: ProjectDocAccessor,
  boardId: BoardId,
  block: WireframeBlock,
  rect: Rect,
) {
  return placeInSection(project, boardId, () => {
    const shape = placeShape(project, boardId, "rect", rect);
    setShapeSemantic(project, boardId, shape.id, block);
    return shape;
  });
}
