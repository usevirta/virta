import type { Flow } from "@virta/schema";

export type LayoutMode = "designed" | "fit";
type Size = { width: number; height: number };

/**
 * Returns the iframe viewport and its scale within the parent. For an overlay the
 * parent is the unscaled base screen, so the device transform applies to both.
 */
export function layerBox(
  device: Size,
  position: Flow["overlayPosition"],
  stage: Size,
  mode: LayoutMode,
): Size & { scale: number } {
  const fullWidth = !position || position === "bottom";
  const fullHeight = !position || position === "right";
  const width = fullWidth ? stage.width : 0.9 * stage.width;
  const height = fullHeight ? stage.height : 0.9 * stage.height;
  if (mode === "designed") {
    return {
      width: device.width,
      height: device.height,
      scale: Math.min(1, width / device.width, height / device.height),
    };
  }
  return {
    width: fullWidth ? width : Math.min(device.width, width),
    height: fullHeight ? height : Math.min(device.height, height),
    scale: 1,
  };
}
