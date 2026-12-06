import { describe, expect, it } from "vitest";
import { shapeToolRect } from "./shape-tool";
import { textFontSize } from "./text-tool";

describe("shapeToolRect", () => {
  it("makes a default shape centered on a click", () => {
    const start = { x: 500, y: 300 };
    expect(shapeToolRect({ start, end: { x: 501, y: 301 }, zoom: 1 })).toEqual({
      x: 380,
      y: 220,
      w: 240,
      h: 160,
    });
  });

  it("spans a drag in any direction, and Shift keeps a square", () => {
    const start = { x: 100, y: 100 };
    expect(shapeToolRect({ start, end: { x: 40, y: 180 }, zoom: 1 })).toEqual({
      x: 40,
      y: 100,
      w: 60,
      h: 80,
    });
    expect(shapeToolRect({ start, end: { x: 160, y: 120 }, zoom: 1, square: true })).toEqual({
      x: 100,
      y: 100,
      w: 60,
      h: 60,
    });
  });

  it("measures the click threshold on screen", () => {
    const start = { x: 0, y: 0 };
    expect(shapeToolRect({ start, end: { x: 10, y: 0 }, zoom: 0.25 }).w).toBe(240);
    expect(shapeToolRect({ start, end: { x: 10, y: 0 }, zoom: 1 }).w).toBe(10);
  });
});

describe("textFontSize", () => {
  it("keeps new text readable on screen", () => {
    expect(textFontSize(1)).toBe(24);
    expect(textFontSize(0.5)).toBe(48);
    expect(textFontSize(0.05)).toBe(160);
    expect(textFontSize(4)).toBe(24);
  });
});
