export type Side = "top" | "right" | "bottom" | "left";
export type Align = "start" | "center" | "end";
/** `bottom-start`, `right-start`, `top`, ...: the side of the anchor, then the alignment on it. */
export type Placement = Side | `${Side}-${Exclude<Align, "center">}`;

/** What an overlay can be anchored to: an element, a rectangle or a point. */
export type Anchor = Element | DOMRect | { x: number; y: number };

export const VIEWPORT_PADDING = 8;
export const DEFAULT_OFFSET = 6;

export function parsePlacement(placement: Placement): { side: Side; align: Align } {
  const [side, align] = placement.split("-") as [Side, Exclude<Align, "center"> | undefined];
  return { side, align: align ?? "center" };
}

export type PositionProps = {
  side: Side;
  align: Align;
  sideOffset: number;
  collisionPadding: number;
  avoidCollisions: true;
  sticky: "always";
};

/**
 * The one positioning policy of every anchored overlay (popover, menu, tooltip): requested
 * placement, flip to the opposite side when it does not fit, stay inside the viewport.
 */
export function positionProps(placement: Placement, offset = DEFAULT_OFFSET): PositionProps {
  const { side, align } = parsePlacement(placement);
  return {
    side,
    align,
    sideOffset: offset,
    collisionPadding: VIEWPORT_PADDING,
    avoidCollisions: true,
    sticky: "always",
  };
}

export type Measurable = { getBoundingClientRect(): DOMRect };

function toRect(anchor: Anchor): DOMRect {
  if (anchor instanceof Element) return anchor.getBoundingClientRect();
  if (anchor instanceof DOMRect) return anchor;
  return new DOMRect(anchor.x, anchor.y, 0, 0);
}

/** A measurable object for any Anchor, usable as a Radix `virtualRef` (wrap it in `{ current }`). */
export function measurable(anchor: Anchor): Measurable {
  return { getBoundingClientRect: () => toRect(anchor) };
}
