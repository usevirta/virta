import { describe, expect, it } from "vitest";
import { layerBox } from "./layout";

const desktop = { width: 1440, height: 900 };
const stage = { width: 390, height: 844 };
const small = { width: 240, height: 300 };

describe("as designed", () => {
  it("keeps the original viewport and scales down along the limiting axis", () => {
    expect(layerBox(desktop, undefined, stage, "designed")).toEqual({
      ...desktop,
      scale: 390 / 1440,
    });
    expect(layerBox(stage, undefined, small, "designed").scale).toBe(300 / 844);
    expect(layerBox(small, undefined, stage, "designed")).toEqual({ ...small, scale: 1 });
  });

  it.each([
    ["center", 0.9, 0.9],
    ["bottom", 1, 0.9],
    ["right", 0.9, 1],
  ] as const)("fits a %s overlay relative to the unscaled screen", (position, x, y) => {
    const base = layerBox(desktop, undefined, stage, "designed");
    const wide = { width: 2880, height: 300 };
    const tall = { width: 240, height: 1800 };
    expect(layerBox(wide, position, base, "designed")).toEqual({ ...wide, scale: x / 2 });
    expect(layerBox(tall, position, base, "designed")).toEqual({ ...tall, scale: y / 2 });
    expect(layerBox(small, position, base, "designed")).toEqual({ ...small, scale: 1 });
  });
});

describe("fit to screen", () => {
  it("uses the full stage for both larger and smaller screens", () => {
    expect(layerBox(desktop, undefined, stage, "fit")).toEqual({ ...stage, scale: 1 });
    expect(layerBox(small, undefined, stage, "fit")).toEqual({ ...stage, scale: 1 });
  });

  it.each([
    ["center", 351, 0.9 * 844, 240, 300],
    ["bottom", 390, 0.9 * 844, 390, 300],
    ["right", 351, 844, 240, 844],
  ] as const)("resizes a %s overlay without scaling", (position, width, height, w, h) => {
    expect(layerBox(desktop, position, stage, "fit")).toEqual({ width, height, scale: 1 });
    expect(layerBox(small, position, stage, "fit")).toEqual({ width: w, height: h, scale: 1 });
  });
});
