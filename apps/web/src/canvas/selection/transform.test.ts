import { describe, expect, it } from "vitest";
import { corners } from "./hit-test";
import {
  applyResize,
  applyRotation,
  angleAround,
  boundsOf,
  resizeFrame,
  selectionFrame,
  snapAngle,
  type Geometry,
} from "./transform";

const box = (x: number, y: number, w: number, h: number, rotation = 0): Geometry => ({
  x,
  y,
  w,
  h,
  rotation,
});

describe("selection frame", () => {
  it("is the node's own box for one node and the union of bounds for several", () => {
    const rotated = box(0, 0, 100, 20, 90);
    expect(selectionFrame([rotated])).toEqual(rotated);
    const union = selectionFrame([box(0, 0, 10, 10), box(40, 50, 10, 10)]);
    expect(union).toEqual({ x: 0, y: 0, w: 50, h: 60, rotation: 0 });
    expect(selectionFrame([])).toBeNull();
  });

  it("bounds a rotated box by its corners", () => {
    const bounds = boundsOf(box(0, 0, 100, 20, 90));
    expect(bounds.x).toBeCloseTo(40);
    expect(bounds.y).toBeCloseTo(-40);
    expect(bounds.w).toBeCloseTo(20);
    expect(bounds.h).toBeCloseTo(100);
  });
});

describe("resizeFrame", () => {
  const frame = box(100, 100, 200, 100);

  it("keeps the opposite corner fixed", () => {
    const next = resizeFrame(frame, "se", { x: 50, y: 20 });
    expect(next).toEqual({ x: 100, y: 100, w: 250, h: 120, rotation: 0 });
    const west = resizeFrame(frame, "nw", { x: 30, y: 10 });
    expect(west).toEqual({ x: 130, y: 110, w: 170, h: 90, rotation: 0 });
  });

  it("changes one side from an edge handle", () => {
    expect(resizeFrame(frame, "e", { x: 40, y: 99 })).toEqual({
      x: 100,
      y: 100,
      w: 240,
      h: 100,
      rotation: 0,
    });
    expect(resizeFrame(frame, "s", { x: 99, y: -30 })).toEqual({
      x: 100,
      y: 100,
      w: 200,
      h: 70,
      rotation: 0,
    });
  });

  it("keeps the ratio with Shift", () => {
    const next = resizeFrame(frame, "se", { x: 100, y: 0 }, { keepRatio: true });
    expect(next.w / next.h).toBeCloseTo(2);
    expect(next.x).toBe(100);
    expect(next.y).toBe(100);
    const edge = resizeFrame(frame, "e", { x: 100, y: 0 }, { keepRatio: true });
    expect(edge.w / edge.h).toBeCloseTo(2);
  });

  it("resizes from the center with Alt", () => {
    const next = resizeFrame(frame, "e", { x: 20, y: 0 }, { fromCenter: true });
    expect(next).toEqual({ x: 80, y: 100, w: 240, h: 100, rotation: 0 });
  });

  it("never collapses below the minimum size", () => {
    const next = resizeFrame(frame, "e", { x: -500, y: 0 });
    expect(next.w).toBe(1);
  });

  it("measures the drag along the rotated axes and keeps the opposite corner in place", () => {
    const rotated = box(0, 0, 100, 50, 90);
    // Rotated 90 degrees clockwise: the local "east" edge now faces down on screen.
    const next = resizeFrame(rotated, "e", { x: 0, y: 30 });
    expect(next.w).toBeCloseTo(130);
    expect(next.h).toBe(50);
    const before = corners(rotated);
    const after = corners(next);
    // The west edge corners (nw, sw) did not move.
    expect(after[0].x).toBeCloseTo(before[0].x);
    expect(after[0].y).toBeCloseTo(before[0].y);
    expect(after[3].x).toBeCloseTo(before[3].x);
    expect(after[3].y).toBeCloseTo(before[3].y);
  });
});

describe("multi-selection resize", () => {
  it("scales positions and sizes proportionally with the frame", () => {
    const nodes = new Map<string, Geometry>([
      ["a", box(0, 0, 100, 50)],
      ["b", box(200, 100, 100, 100)],
    ]);
    const from = selectionFrame([...nodes.values()]);
    if (!from) throw new Error("no frame");
    expect(from).toEqual({ x: 0, y: 0, w: 300, h: 200, rotation: 0 });
    const to = resizeFrame(from, "se", { x: 300, y: 200 });
    expect(to).toEqual({ x: 0, y: 0, w: 600, h: 400, rotation: 0 });
    const result = applyResize(nodes, from, to, false);
    expect(result.get("a")).toEqual({ x: 0, y: 0, w: 200, h: 100, rotation: 0 });
    expect(result.get("b")).toEqual({ x: 400, y: 200, w: 200, h: 200, rotation: 0 });
  });

  it("scales around the opposite corner when dragging from the top left", () => {
    const nodes = new Map<string, Geometry>([
      ["a", box(0, 0, 100, 100)],
      ["b", box(100, 100, 100, 100)],
    ]);
    const from = selectionFrame([...nodes.values()]);
    if (!from) throw new Error("no frame");
    const to = resizeFrame(from, "nw", { x: 100, y: 100 });
    expect(to).toEqual({ x: 100, y: 100, w: 100, h: 100, rotation: 0 });
    const result = applyResize(nodes, from, to, false);
    expect(result.get("a")).toEqual({ x: 100, y: 100, w: 50, h: 50, rotation: 0 });
    expect(result.get("b")).toEqual({ x: 150, y: 150, w: 50, h: 50, rotation: 0 });
  });

  it("gives a single node the new frame as is", () => {
    const nodes = new Map<string, Geometry>([["a", box(10, 10, 50, 50, 30)]]);
    const to = box(0, 0, 80, 20, 30);
    expect(applyResize(nodes, box(10, 10, 50, 50, 30), to, true).get("a")).toEqual(to);
  });
});

describe("rotation", () => {
  it("measures the angle clockwise from up", () => {
    const center = { x: 0, y: 0 };
    expect(angleAround(center, { x: 0, y: -10 })).toBeCloseTo(0);
    expect(angleAround(center, { x: 10, y: 0 })).toBeCloseTo(90);
    expect(angleAround(center, { x: 0, y: 10 })).toBeCloseTo(180);
  });

  it("rotates nodes rigidly around the selection center", () => {
    const nodes = new Map<string, Geometry>([
      ["a", box(0, 0, 20, 20)],
      ["b", box(80, 0, 20, 20)],
    ]);
    const result = applyRotation(nodes, { x: 50, y: 10 }, 180);
    const a = result.get("a");
    const b = result.get("b");
    expect(a?.x).toBeCloseTo(80);
    expect(a?.y).toBeCloseTo(0);
    expect(a?.rotation).toBe(180);
    expect(b?.x).toBeCloseTo(0);
    expect(b?.rotation).toBe(180);
  });

  it("snaps to 15 degree steps", () => {
    expect(snapAngle(52)).toBe(45);
    expect(snapAngle(-8)).toBe(-15);
  });
});
