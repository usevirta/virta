import { useContext, useSyncExternalStore } from "react";
import { CameraContext } from "../camera-hooks";
import { visibleBoardRect, type Camera, type Rect, type Size } from "../coords";

const NO_SUBSCRIPTION = () => () => undefined;
const ALWAYS = () => true;

/**
 * True when `rect` (board units) is on screen or within one screen of it in every direction. A
 * canvas whose size is not known yet counts everything as near.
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

/**
 * Simple visibility gate for live frames: frames far off screen unmount their iframe and close
 * their page source. Virtualization with thumbnails and a live frame budget replaces it (M1-24).
 * Outside a viewport (tests, previews) everything is near.
 */
export function useNearViewport(rect: Rect): boolean {
  const camera = useContext(CameraContext);
  const read = camera
    ? () => isNearViewport(rect, camera.getSnapshot(), camera.getViewport())
    : ALWAYS;
  return useSyncExternalStore(camera?.subscribe ?? NO_SUBSCRIPTION, read, read);
}
