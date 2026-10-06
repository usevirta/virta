import type { AnchorRect } from "./shell-store";

/** Geometry of the Focus inspector card, from the mock (16 · Focus). */
export const CARD_WIDTH = 304;
export const CARD_MARGIN = 16;
/** Below the pills at the top. */
export const CARD_TOP = 76;
/** Above the tool dock at the bottom. */
export const CARD_BOTTOM = 92;
/** The connector meets the card this far below its top edge. */
const CONNECTOR_OFFSET = 22;

export type CardPlacement = {
  x: number;
  y: number;
  maxHeight: number;
  /** Side of the anchor the card is on; null when it could not sit beside it. */
  side: "left" | "right" | null;
  /** Dashed connector from the anchor edge to the card (horizontal), when beside the anchor. */
  connector: { x: number; y: number; width: number } | null;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Places the card beside the anchor (right first, then left), vertically aligned with its top, and
 * always inside the viewport between the pills and the dock. Without an anchor it sits top right.
 */
export function placeInspectorCard(
  anchor: AnchorRect | null,
  viewport: { width: number; height: number },
  cardHeight: number,
): CardPlacement {
  const maxHeight = Math.max(0, viewport.height - CARD_TOP - CARD_BOTTOM);
  const height = Math.min(cardHeight, maxHeight);
  const minX = CARD_MARGIN;
  const maxX = viewport.width - CARD_WIDTH - CARD_MARGIN;
  if (!anchor)
    return { x: Math.max(minX, maxX), y: CARD_TOP, maxHeight, side: null, connector: null };

  const right = anchor.left + anchor.width;
  const bottom = anchor.top + anchor.height;
  let side: CardPlacement["side"] = null;
  let x = maxX;
  if (right + CARD_MARGIN + CARD_WIDTH <= viewport.width - CARD_MARGIN) {
    side = "right";
    x = right + CARD_MARGIN;
  } else if (anchor.left - CARD_MARGIN - CARD_WIDTH >= CARD_MARGIN) {
    side = "left";
    x = anchor.left - CARD_MARGIN - CARD_WIDTH;
  }
  x = clamp(x, minX, maxX);
  const y = clamp(anchor.top, CARD_TOP, viewport.height - CARD_BOTTOM - height);

  let connector: CardPlacement["connector"] = null;
  if (side) {
    const lineY = clamp(y + CONNECTOR_OFFSET, anchor.top + 4, bottom - 4);
    const from = side === "right" ? right : x + CARD_WIDTH;
    const to = side === "right" ? x : anchor.left;
    connector = { x: Math.min(from, to), y: lineY, width: Math.abs(to - from) };
  }
  return { x, y, maxHeight, side, connector };
}
