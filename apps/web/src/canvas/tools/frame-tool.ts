import { defaultFrameSize, type FrameRect, type Point } from "../frame/create-frame";
import type { BreakpointSettings } from "../../doc/breakpoint-ops";

/** A press that moves less than this (screen pixels) is a click, not a drag. */
export const FRAME_DRAG_THRESHOLD = 4;

/**
 * The rectangle a frame-tool gesture draws, in board units. A drag spans its two corners in any
 * direction (Shift keeps a square); a click makes a frame at the default breakpoint size with its
 * top-left corner under the pointer.
 */
export function frameToolRect(input: {
  start: Point;
  end: Point;
  /** Camera zoom, to measure the drag in screen pixels. */
  zoom: number;
  settings: BreakpointSettings;
  square?: boolean;
}): FrameRect {
  const { start, end, zoom, settings } = input;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.hypot(dx, dy) * zoom < FRAME_DRAG_THRESHOLD) {
    const size = defaultFrameSize(settings);
    return { x: start.x, y: start.y, w: size.w, h: size.h };
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  const w = input.square ? side : Math.abs(dx);
  const h = input.square ? side : Math.abs(dy);
  return {
    x: dx < 0 ? start.x - w : start.x,
    y: dy < 0 ? start.y - h : start.y,
    w: Math.max(1, w),
    h: Math.max(1, h),
  };
}
