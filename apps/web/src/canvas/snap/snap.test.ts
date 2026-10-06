import { describe, expect, it } from "vitest";
import { snapMove, snapResize, snapTargets, snapThreshold } from "./snap";
import type { Rect } from "../coords";

const rect = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const frame = (id: string, x: number, y: number, w: number, h: number, extra = {}) => ({
  id,
  box: { type: "frame", x, y, w, h, rotation: 0, ...extra },
});

describe("snapThreshold", () => {
  it("is 6 screen pixels in board units at any zoom", () => {
    expect(snapThreshold(1)).toBe(6);
    expect(snapThreshold(2)).toBe(3);
    expect(snapThreshold(0.5)).toBe(12);
    expect(snapThreshold(4, 8)).toBe(2);
  });
});

describe("snapTargets", () => {
  const visible = rect(0, 0, 1000, 800);
  const nodes = [
    frame("a", 100, 100, 50, 50),
    frame("b", 2000, 100, 50, 50),
    frame("c", 200, 200, 50, 50),
    { id: "d", box: { type: "connector", x: 10, y: 10, w: 20, h: 20, rotation: 0 } },
    frame("e", 1004, 0, 50, 50),
  ];

  it("keeps visible nodes, drops the moving ones, connectors and what is off screen", () => {
    expect(snapTargets(nodes, new Set(["c"]), visible, 2)).toEqual([rect(100, 100, 50, 50)]);
  });

  it("widens the viewport by the threshold", () => {
    expect(snapTargets(nodes, new Set(["a", "c"]), visible, 6)).toEqual([rect(1004, 0, 50, 50)]);
    expect(snapTargets(nodes, new Set(["a", "c"]), visible, 2)).toEqual([]);
  });

  it("uses the axis-aligned bounds of a rotated node", () => {
    const [bounds] = snapTargets(
      [frame("r", 0, 0, 100, 20, { rotation: 90 })],
      new Set(),
      visible,
      6,
    );
    expect(bounds?.w).toBeCloseTo(20);
    expect(bounds?.h).toBeCloseTo(100);
  });
});

describe("snapMove", () => {
  const target = rect(100, 100, 200, 100);

  it("snaps an edge to an edge within the threshold", () => {
    const result = snapMove(rect(304, 400, 50, 50), [target], 6);
    expect(result.dx).toBe(-4);
    expect(result.dy).toBe(0);
    expect(result.guides).toEqual([{ axis: "x", value: 300, from: 100, to: 450 }]);
  });

  it("snaps centers to centers and edges to centers", () => {
    expect(snapMove(rect(176, 400, 50, 50), [target], 6).dx).toBe(-1);
    const middle = snapMove(rect(500, 147, 50, 4), [target], 6);
    expect(middle.dy).toBe(1);
    const edgeToCenter = snapMove(rect(500, 247, 50, 50), [rect(0, 100, 400, 300)], 6);
    expect(edgeToCenter.dy).toBe(3);
  });

  it("does not snap beyond the threshold, and scales it with zoom", () => {
    const moving = rect(307, 400, 50, 50);
    expect(snapMove(moving, [target], snapThreshold(1)).dx).toBe(0);
    expect(snapMove(moving, [target], snapThreshold(0.5)).dx).toBe(-7);
    expect(snapMove(moving, [target], snapThreshold(4)).dx).toBe(0);
  });

  it("snaps each axis on its own", () => {
    const result = snapMove(rect(303, 197, 20, 20), [target], 6);
    expect(result.dx).toBe(-3);
    expect(result.dy).toBe(3);
    expect(result.guides.map((g) => g.axis).sort()).toEqual(["x", "y"]);
  });

  it("prefers the closest candidate", () => {
    const result = snapMove(rect(98, 400, 10, 10), [rect(100, 0, 10, 10), rect(97, 0, 10, 10)], 6);
    expect(result.dx).toBe(-1);
  });

  it("returns no offset and no guide when nothing is near", () => {
    expect(snapMove(rect(900, 900, 10, 10), [target], 6)).toEqual({
      dx: 0,
      dy: 0,
      guides: [],
      spacing: [],
    });
  });

  it("centers between two neighbors with equal-spacing guides", () => {
    const left = rect(0, 0, 100, 100);
    const right = rect(300, 0, 100, 100);
    const result = snapMove(rect(173, 10, 50, 50), [left, right], 6);
    expect(result.dx).toBe(2);
    expect(result.spacing.map((s) => s.gap)).toEqual([75, 75]);
    expect(result.spacing[0]).toMatchObject({ axis: "x", from: 100, to: 175 });
  });

  it("repeats the gap between two nodes", () => {
    const targets = [rect(0, 0, 100, 100), rect(150, 0, 100, 100)];
    const result = snapMove(rect(303, 0, 100, 100), targets, 6);
    expect(result.dx).toBe(-3);
    expect(result.spacing.map((s) => s.gap)).toEqual([50, 50]);
  });

  it("matches equal spacing on the vertical axis too", () => {
    const targets = [rect(0, 0, 100, 100), rect(0, 150, 100, 100)];
    const result = snapMove(rect(0, 298, 100, 100), targets, 6);
    expect(result.dy).toBe(2);
    expect(result.spacing[0]).toMatchObject({ axis: "y", gap: 50 });
  });
});

describe("snapResize", () => {
  const targets = [rect(500, 0, 100, 100)];
  const frame0 = { x: 0, y: 0, w: 497, h: 80, rotation: 0 };

  it("snaps the dragged edge and keeps the opposite one", () => {
    const east = snapResize(frame0, "e", targets, 6);
    expect(east.frame).toMatchObject({ x: 0, w: 500 });
    expect(east.guides[0]).toMatchObject({ axis: "x", value: 500 });
    const west = snapResize({ ...frame0, x: 503, w: 100 }, "w", targets, 6);
    expect(west.frame).toMatchObject({ x: 500, w: 103 });
  });

  it("snaps both axes of a corner handle and leaves the other axis alone for a side handle", () => {
    const corner = snapResize({ x: 0, y: 0, w: 497, h: 97, rotation: 0 }, "se", targets, 6);
    expect(corner.frame).toMatchObject({ w: 500, h: 100 });
    const side = snapResize({ x: 0, y: 0, w: 497, h: 97, rotation: 0 }, "e", targets, 6);
    expect(side.frame.h).toBe(97);
  });

  it("does not snap a rotated frame or shrink below the minimum size", () => {
    expect(snapResize({ ...frame0, rotation: 30 }, "e", targets, 6).frame).toEqual({
      ...frame0,
      rotation: 30,
    });
    const tiny = snapResize(
      { x: 500, y: 0, w: 2, h: 10, rotation: 0 },
      "w",
      [rect(502.5, 0, 1, 1)],
      6,
    );
    expect(tiny.frame.w).toBeGreaterThanOrEqual(1);
  });
});
