import type { ShapeKind } from "@virta/schema/ops";

const round = (value: number) => Math.round(value * 100) / 100;

/** A size or inset as drawn: negative, infinite or missing values count as 0. */
const size = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * SVG path of a diamond or triangle filling a `w` x `h` box, its outline `inset` from the edges
 * (half the stroke width, so the stroke stays inside the node's box). Points on an edge midpoint
 * stay there; the triangle points up with its base on the bottom edge. A box with no width or
 * height (or an invalid one) collapses to a line or a point, never a mirrored or invalid path.
 */
export function polygonPath(
  kind: "diamond" | "triangle",
  width: number,
  height: number,
  inset = 0,
): string {
  const w = size(width);
  const h = size(height);
  const i = Math.min(size(inset), w / 2, h / 2);
  const points =
    kind === "diamond"
      ? [
          [w / 2, i],
          [w - i, h / 2],
          [w / 2, h - i],
          [i, h / 2],
        ]
      : [
          [w / 2, i],
          [w - i, h - i],
          [i, h - i],
        ];
  return `${points.map(([x, y], index) => `${index === 0 ? "M" : "L"}${round(x ?? 0)} ${round(y ?? 0)}`).join(" ")} Z`;
}

/** Whether a shape kind is drawn as a polygon path (the others are SVG rect and ellipse). */
export function isPolygon(kind: ShapeKind): kind is "diamond" | "triangle" {
  return kind === "diamond" || kind === "triangle";
}

/** Padding around a shape's text: a triangle keeps it in its wider lower part. */
export function shapeTextPadding(kind: ShapeKind, w: number, h: number): string {
  if (kind !== "triangle") return "12px";
  return `${round(size(h) * 0.35)}px ${round(size(w) * 0.2)}px 12px`;
}

const DARK_INK = "#16191E";
const LIGHT_INK = "#FFFFFF";

/**
 * Text color inside a shape: dark on light fills, white on dark ones (relative luminance of a
 * `#rgb` or `#rrggbb` fill). Fills it cannot read get the dark ink.
 */
export function shapeInk(fill: string): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(fill.trim())?.[1];
  if (!hex) return DARK_INK;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((at) => {
    const channel = parseInt(full.slice(at, at + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
  return luminance < 0.25 ? LIGHT_INK : DARK_INK;
}
