import type { Rect } from "../coords";
import "./selection.css";

/** The rubber band of a marquee drag, in canvas (screen) pixels. */
export function Marquee({ rect }: { rect: Rect }) {
  return (
    <div
      className="sel-marquee"
      aria-hidden="true"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    />
  );
}
