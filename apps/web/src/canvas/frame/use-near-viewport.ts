import { visibleBoardRect, type Camera, type Rect, type Size } from "../coords";

/**
 * True when `rect` (board units) is on screen or within one screen of it in every direction. A
 * canvas whose size is not known yet counts everything as near. Frames further away are never
 * live (see `virtualizer.ts`).
 */
export function isNearViewport(rect: Rect, camera: Camera, size: Size): boolean {
  if (size.width <= 0 || size.height <= 0) return true;
  const view = visibleBoardRect(camera, size);
  return (
    rect.x + rect.w >= view.x - view.w &&
    rect.x <= view.x + 2 * view.w &&
    rect.y + rect.h >= view.y - view.h &&
    rect.y <= view.y + 2 * view.h
  );
}
