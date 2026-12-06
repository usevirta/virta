import { describe, expect, it } from "vitest";
import { polygonPath, shapeInk, shapeTextPadding } from "./shape-path";

describe("polygonPath", () => {
  it("draws a diamond through the edge midpoints of the box", () => {
    expect(polygonPath("diamond", 260, 240)).toBe("M130 0 L260 120 L130 240 L0 120 Z");
  });

  it("draws a triangle with its apex on top and its base on the bottom edge", () => {
    expect(polygonPath("triangle", 240, 160)).toBe("M120 0 L240 160 L0 160 Z");
  });

  it("keeps the stroke inside the box by insetting the outline", () => {
    expect(polygonPath("diamond", 100, 50, 1.5)).toBe("M50 1.5 L98.5 25 L50 48.5 L1.5 25 Z");
    expect(polygonPath("triangle", 100, 50, 3)).toBe("M50 3 L97 47 L3 47 Z");
  });

  it("never insets past the middle of a tiny box", () => {
    expect(polygonPath("triangle", 4, 2, 10)).toBe("M2 1 L3 1 L1 1 Z");
  });

  it("draws an empty or invalid box as a point, never mirrored or with NaN", () => {
    for (const kind of ["diamond", "triangle"] as const) {
      for (const [w, h] of [
        [0, 0],
        [0, 80],
        [-100, -50],
        [Number.NaN, 40],
        [Number.POSITIVE_INFINITY, 40],
      ] as const) {
        const path = polygonPath(kind, w, h, 3);
        expect(path).not.toMatch(/NaN|Infinity|-/);
        expect(path).toMatch(/^M0 [0-9.]+( L0 [0-9.]+)+ Z$/);
      }
    }
    expect(polygonPath("diamond", 100, -20, 2)).toBe("M50 0 L100 0 L50 0 L0 0 Z");
    expect(polygonPath("triangle", 10, 10, -4)).toBe("M5 0 L10 10 L0 10 Z");
    expect(shapeTextPadding("triangle", -10, Number.NaN)).toBe("0px 0px 12px");
  });
});

describe("shapeInk", () => {
  it("writes dark on light fills and white on dark ones", () => {
    expect(shapeInk("#FFF1D6")).toBe("#16191E");
    expect(shapeInk("#16191E")).toBe("#FFFFFF");
    expect(shapeInk("#5B3DF5")).toBe("#FFFFFF");
    expect(shapeInk("#fff")).toBe("#16191E");
    expect(shapeInk("tomato")).toBe("#16191E");
  });
});
