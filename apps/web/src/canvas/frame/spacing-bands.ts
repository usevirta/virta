/*
 * Geometry of the padding and margin overlay of the element selected in edit mode (Spacing
 * panel, 04 · Visual editor), in frame document pixels.
 */

export type Side = "top" | "right" | "bottom" | "left";

export type Box = { x: number; y: number; width: number; height: number };
export type Band = Box & { side: Side };
export type SpacingBands = { padding: Band[]; margin: Band[] };

const px = (styles: Readonly<Record<string, string>>, property: string) => {
  const value = Number.parseFloat(styles[property] ?? "");
  return Number.isFinite(value) ? value : 0;
};

const visible = (band: Band) => band.width > 0 && band.height > 0;

/**
 * The padding and margin bands around an element, from its border box `rect` and its computed
 * styles (padding, margin and border widths in pixels). Bands of zero or negative size are left
 * out; a negative margin has no band.
 */
export function spacingBands(rect: Box, styles: Readonly<Record<string, string>>): SpacingBands {
  const border = (side: Side) => Math.max(0, px(styles, `border-${side}-width`));
  const pad = (side: Side) => Math.max(0, px(styles, `padding-${side}`));
  const mar = (side: Side) => Math.max(0, px(styles, `margin-${side}`));
  const inner = {
    x: rect.x + border("left"),
    y: rect.y + border("top"),
    width: rect.width - border("left") - border("right"),
    height: rect.height - border("top") - border("bottom"),
  };
  const padding: Band[] = [
    { side: "top", x: inner.x, y: inner.y, width: inner.width, height: pad("top") },
    {
      side: "right",
      x: inner.x + inner.width - pad("right"),
      y: inner.y + pad("top"),
      width: pad("right"),
      height: inner.height - pad("top") - pad("bottom"),
    },
    {
      side: "bottom",
      x: inner.x,
      y: inner.y + inner.height - pad("bottom"),
      width: inner.width,
      height: pad("bottom"),
    },
    {
      side: "left",
      x: inner.x,
      y: inner.y + pad("top"),
      width: pad("left"),
      height: inner.height - pad("top") - pad("bottom"),
    },
  ];
  const margin: Band[] = [
    {
      side: "top",
      x: rect.x - mar("left"),
      y: rect.y - mar("top"),
      width: rect.width + mar("left") + mar("right"),
      height: mar("top"),
    },
    { side: "right", x: rect.x + rect.width, y: rect.y, width: mar("right"), height: rect.height },
    {
      side: "bottom",
      x: rect.x - mar("left"),
      y: rect.y + rect.height,
      width: rect.width + mar("left") + mar("right"),
      height: mar("bottom"),
    },
    { side: "left", x: rect.x - mar("left"), y: rect.y, width: mar("left"), height: rect.height },
  ];
  return { padding: padding.filter(visible), margin: margin.filter(visible) };
}
