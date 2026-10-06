import { describe, expect, it } from "vitest";
import {
  CARD_BOTTOM,
  CARD_MARGIN,
  CARD_TOP,
  CARD_WIDTH,
  placeInspectorCard,
} from "./inspector-placement";

const VIEWPORT = { width: 1440, height: 900 };
const rect = (left: number, top: number, width = 200, height = 120) => ({
  left,
  top,
  width,
  height,
});

function inside(x: number, y: number, height: number) {
  expect(x).toBeGreaterThanOrEqual(CARD_MARGIN);
  expect(x + CARD_WIDTH).toBeLessThanOrEqual(VIEWPORT.width - CARD_MARGIN);
  expect(y).toBeGreaterThanOrEqual(CARD_TOP);
  expect(y + height).toBeLessThanOrEqual(VIEWPORT.height - CARD_BOTTOM);
}

describe("placeInspectorCard", () => {
  it("sits top right without an anchor", () => {
    const placed = placeInspectorCard(null, VIEWPORT, 400);
    expect(placed).toMatchObject({ x: 1440 - CARD_WIDTH - CARD_MARGIN, y: CARD_TOP, side: null });
  });

  it("goes to the right of the anchor with a connector from its edge", () => {
    const placed = placeInspectorCard(rect(300, 300), VIEWPORT, 400);
    expect(placed.side).toBe("right");
    expect(placed.x).toBe(500 + CARD_MARGIN);
    expect(placed.y).toBe(300);
    expect(placed.connector).toEqual({ x: 500, y: 322, width: CARD_MARGIN });
  });

  it.each([
    ["left edge", rect(-150, 400)],
    ["right edge", rect(1350, 400)],
    ["top edge", rect(600, -80)],
    ["bottom edge", rect(600, 860)],
    ["top left corner", rect(-100, -100)],
    ["bottom right corner", rect(1400, 880, 300, 300)],
    ["whole viewport", rect(0, 0, 1440, 900)],
  ])("stays inside the viewport for an anchor at the %s", (_, anchor) => {
    const placed = placeInspectorCard(anchor, VIEWPORT, 500);
    inside(placed.x, placed.y, Math.min(500, placed.maxHeight));
  });

  it("switches to the left side near the right edge", () => {
    const placed = placeInspectorCard(rect(1200, 300), VIEWPORT, 400);
    expect(placed.side).toBe("left");
    expect(placed.x + CARD_WIDTH).toBe(1200 - CARD_MARGIN);
    expect(placed.connector?.x).toBe(1200 - CARD_MARGIN);
  });

  it("limits the card height to the space between the pills and the dock", () => {
    const placed = placeInspectorCard(rect(300, 300), VIEWPORT, 2000);
    expect(placed.maxHeight).toBe(900 - CARD_TOP - CARD_BOTTOM);
    expect(placed.y).toBe(CARD_TOP);
  });
});
