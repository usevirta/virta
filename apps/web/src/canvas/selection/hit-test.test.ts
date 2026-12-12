import { describe, expect, it } from "vitest";
import {
  containsPoint,
  corners,
  hitTest,
  marqueeHits,
  rectContainsBox,
  rectIntersectsBox,
  type HitItem,
} from "./hit-test";

const item = (id: string, x: number, y: number, w: number, h: number, rotation = 0): HitItem => ({
  id,
  x,
  y,
  w,
  h,
  rotation,
});

describe("hit testing", () => {
  it("widens only the thin axes of straight freehand strokes, even after rotation", () => {
    const horizontal = { ...item("pen", 0, 0, 80, 1), type: "freehand" };
    const vertical = { ...item("pen", 0, 0, 1, 80), type: "freehand" };
    expect(hitTest([horizontal], { x: 40, y: -3.5 })).toBe("pen");
    expect(hitTest([horizontal], { x: 40, y: 4.5 })).toBe("pen");
    expect(hitTest([horizontal], { x: 81, y: 0 })).toBeNull();
    expect(hitTest([vertical], { x: -3, y: 40 })).toBe("pen");
    expect(hitTest([{ ...horizontal, rotation: 90 }], { x: 43, y: 10 })).toBe("pen");
    expect(hitTest([{ ...horizontal, type: "shape" }], { x: 40, y: 3 })).toBeNull();
  });

  it("rotates corners around the center", () => {
    const [nw, ne] = corners({ x: 0, y: 0, w: 100, h: 20, rotation: 90 });
    expect(nw.x).toBeCloseTo(60);
    expect(nw.y).toBeCloseTo(-40);
    expect(ne.x).toBeCloseTo(60);
    expect(ne.y).toBeCloseTo(60);
  });

  it("respects rotation: a point in the unrotated box but outside the rotated one misses", () => {
    const box = { x: 0, y: 0, w: 100, h: 20, rotation: 90 };
    expect(containsPoint(box, { x: 5, y: 10 })).toBe(false);
    // The rotated box is now tall: it covers x 40..60, y -40..60.
    expect(containsPoint(box, { x: 50, y: -30 })).toBe(true);
    expect(containsPoint(box, { x: 50, y: 70 })).toBe(false);
  });

  it("returns the topmost item (last in z-order) under the point", () => {
    const items = [item("under", 0, 0, 200, 200), item("over", 50, 50, 100, 100)];
    expect(hitTest(items, { x: 80, y: 80 })).toBe("over");
    expect(hitTest(items, { x: 10, y: 10 })).toBe("under");
    expect(hitTest(items, { x: 500, y: 500 })).toBeNull();
  });

  it("falls through to the node below when the top one is rotated away", () => {
    const items = [item("under", 0, 0, 100, 100), item("over", 0, 40, 100, 20, 90)];
    // `over` is a vertical bar around x 40..60 after rotation, so x=10 reaches `under`.
    expect(hitTest(items, { x: 10, y: 50 })).toBe("under");
    expect(hitTest(items, { x: 50, y: 5 })).toBe("over");
  });

  it("widens the target by the slop", () => {
    const box = { x: 0, y: 0, w: 10, h: 10, rotation: 0 };
    expect(containsPoint(box, { x: 12, y: 5 })).toBe(false);
    expect(containsPoint(box, { x: 12, y: 5 }, 3)).toBe(true);
  });
});

describe("marquee", () => {
  const rect = { x: 0, y: 0, w: 100, h: 100 };

  it("intersects rotated nodes by their real outline, not their unrotated box", () => {
    // A 100x10 bar centered at (130, 130) rotated -45 degrees: its bounds reach (95, 95), the bar does not.
    const bar = { x: 80, y: 125, w: 100, h: 10, rotation: -45 };
    expect(rectIntersectsBox(rect, bar)).toBe(false);
    // Rotated the other way it lies along the diagonal through the marquee corner.
    expect(rectIntersectsBox(rect, { ...bar, rotation: 45 })).toBe(true);
  });

  it("rejects the axis-aligned bounds corner a rotated square does not cover", () => {
    // Diamond: square rotated 45 degrees centered at (150, 50), half diagonal about 42.4.
    const diamond = { x: 120, y: 20, w: 60, h: 60, rotation: 45 };
    expect(rectIntersectsBox({ x: 0, y: 0, w: 110, h: 30 }, diamond)).toBe(false);
    expect(rectIntersectsBox({ x: 0, y: 0, w: 110, h: 60 }, diamond)).toBe(true);
  });

  it("counts a node fully inside, enclosing, or only touching as intersecting", () => {
    expect(rectIntersectsBox(rect, { x: 10, y: 10, w: 5, h: 5, rotation: 30 })).toBe(true);
    expect(rectIntersectsBox(rect, { x: -50, y: -50, w: 300, h: 300, rotation: 30 })).toBe(true);
    expect(rectIntersectsBox(rect, { x: 100, y: 0, w: 50, h: 50, rotation: 0 })).toBe(true);
    expect(rectIntersectsBox(rect, { x: 101, y: 0, w: 50, h: 50, rotation: 0 })).toBe(false);
  });

  it("returns the intersected ids in z-order", () => {
    const items = [
      item("a", 10, 10, 20, 20),
      item("b", 500, 500, 20, 20),
      item("c", 90, 90, 40, 40),
    ];
    expect(marqueeHits(items, rect)).toEqual(["a", "c"]);
  });

  it("can tell containment from intersection", () => {
    expect(rectContainsBox(rect, { x: 10, y: 10, w: 20, h: 20, rotation: 0 })).toBe(true);
    expect(rectContainsBox(rect, { x: 90, y: 10, w: 40, h: 20, rotation: 0 })).toBe(false);
  });
});
