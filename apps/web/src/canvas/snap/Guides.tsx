import { boardToScreen, type Camera } from "../coords";
import type { SnapGuides } from "./snap";
import "./guides.css";

/**
 * Smart guides of a move or resize in progress: alignment lines and equal-spacing segments with
 * their distance, drawn in screen space at a constant thickness at any zoom.
 */
export function Guides({ guides, camera }: { guides: SnapGuides; camera: Camera }) {
  return (
    <>
      {guides.guides.map((guide) => {
        const start = boardToScreen(
          guide.axis === "x"
            ? { x: guide.value, y: guide.from }
            : { x: guide.from, y: guide.value },
          camera,
        );
        const length = (guide.to - guide.from) * camera.zoom;
        return (
          <div
            key={`${guide.axis}:${guide.value}`}
            className={`sn-line sn-line--${guide.axis}`}
            aria-hidden="true"
            style={
              guide.axis === "x"
                ? { left: start.x, top: start.y, height: length }
                : { left: start.x, top: start.y, width: length }
            }
          />
        );
      })}
      {guides.spacing.map((gap) => {
        const start = boardToScreen(
          gap.axis === "x" ? { x: gap.from, y: gap.at } : { x: gap.at, y: gap.from },
          camera,
        );
        const length = (gap.to - gap.from) * camera.zoom;
        return (
          <div
            key={`${gap.axis}:${gap.from}:${gap.to}:${gap.at}`}
            className={`sn-gap sn-gap--${gap.axis}`}
            aria-hidden="true"
            style={
              gap.axis === "x"
                ? { left: start.x, top: start.y, width: length }
                : { left: start.x, top: start.y, height: length }
            }
          >
            <span className="sn-gap__label">{Math.round(gap.gap)}</span>
          </div>
        );
      })}
    </>
  );
}
