import { describe, expect, it } from "vitest";
import {
  boundaryPoint,
  connectorSlop,
  distanceToRoute,
  ELBOW_STUB,
  elbowPoints,
  resolveConnectorEnds,
  routeConnector,
  simplify,
} from "./connector-routing";

const RIGHT = { x: 1, y: 0 };
const LEFT = { x: -1, y: 0 };
const UP = { x: 0, y: -1 };
const DOWN = { x: 0, y: 1 };

describe("endpoints on the node boundary", () => {
  it("meets the box where the line from its center leaves it, gap included", () => {
    const box = { x: 100, y: 100, w: 200, h: 100, rotation: 0 };
    expect(boundaryPoint(box, { x: 600, y: 150 }, 14)).toEqual({ x: 314, y: 150 });
    expect(boundaryPoint(box, { x: 200, y: 0 }, 0)).toEqual({ x: 200, y: 100 });
    expect(boundaryPoint(box, { x: 0, y: 250 }, 0)).toEqual({ x: 100, y: 200 });
  });

  it("ends attached to two boxes face each other", () => {
    const boxes = {
      a: { x: 0, y: 0, w: 100, h: 100, rotation: 0 },
      b: { x: 300, y: 0, w: 100, h: 100, rotation: 0 },
    };
    const ends = resolveConnectorEnds(
      { start: { nodeId: "a", x: 0, y: 0 }, end: { nodeId: "b", x: 0, y: 0 }, style: "straight" },
      (id) => boxes[id as "a" | "b"],
      10,
    );
    expect(ends.start.point).toEqual({ x: 110, y: 50 });
    expect(ends.end.point).toEqual({ x: 290, y: 50 });
  });
});

describe("elbow routing", () => {
  it("takes one vertical step half way when the ends face each other", () => {
    expect(elbowPoints({ x: 0, y: 0 }, RIGHT, { x: 200, y: 100 }, LEFT)).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ]);
  });

  it("is a single straight segment when the ends are aligned", () => {
    expect(elbowPoints({ x: 0, y: 50 }, RIGHT, { x: 200, y: 50 }, LEFT)).toEqual([
      { x: 0, y: 50 },
      { x: 200, y: 50 },
    ]);
  });

  it("turns once between a horizontal and a vertical end", () => {
    expect(elbowPoints({ x: 0, y: 0 }, RIGHT, { x: 200, y: 150 }, UP)).toEqual([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 150 },
    ]);
    expect(elbowPoints({ x: 0, y: 0 }, DOWN, { x: 200, y: 150 }, LEFT)).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 150 },
      { x: 200, y: 150 },
    ]);
  });

  it("steps out of both ends when they leave back to back", () => {
    const points = elbowPoints({ x: 0, y: 0 }, LEFT, { x: 200, y: 100 }, RIGHT);
    expect(points).toEqual([
      { x: 0, y: 0 },
      { x: -ELBOW_STUB, y: 0 },
      { x: -ELBOW_STUB, y: 50 },
      { x: 200 + ELBOW_STUB, y: 50 },
      { x: 200 + ELBOW_STUB, y: 100 },
      { x: 200, y: 100 },
    ]);
  });

  it("goes past the farther end when both leave the same way", () => {
    expect(elbowPoints({ x: 0, y: 0 }, UP, { x: 100, y: -50 }, UP)).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: -50 - ELBOW_STUB },
      { x: 100, y: -50 - ELBOW_STUB },
      { x: 100, y: -50 },
    ]);
  });

  it("only makes horizontal and vertical segments", () => {
    const route = routeConnector(
      "elbow",
      { point: { x: 10, y: 20 }, direction: DOWN },
      { point: { x: -300, y: -40 }, direction: RIGHT },
    );
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1];
      const b = route.points[i];
      expect(a?.x === b?.x || a?.y === b?.y).toBe(true);
    }
    expect(route.endTip).toEqual(LEFT);
  });
});

describe("routes", () => {
  it("draws a straight route with its label half way and caps along the line", () => {
    const route = routeConnector(
      "straight",
      { point: { x: 0, y: 0 }, direction: RIGHT },
      { point: { x: 100, y: 0 }, direction: LEFT },
    );
    expect(route.d).toBe("M0 0 L100 0");
    expect(route.label).toEqual({ x: 50, y: 0 });
    expect(route.startTip).toEqual(LEFT);
    expect(route.endTip).toEqual(RIGHT);
    expect(distanceToRoute(route, { x: 40, y: 12 })).toBe(12);
  });

  it("draws a curve that leaves each end along its direction", () => {
    const route = routeConnector(
      "curved",
      { point: { x: 0, y: 0 }, direction: RIGHT },
      { point: { x: 200, y: 200 }, direction: UP },
    );
    expect(route.d.startsWith("M0 0 C")).toBe(true);
    expect(route.endTip.y).toBeCloseTo(1);
    expect(distanceToRoute(route, { x: 0, y: 0 })).toBe(0);
  });

  it("simplifies repeated and collinear points", () => {
    expect(
      simplify([
        { x: 0, y: 0 },
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
      ]),
    ).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
  });
});

describe("hit band", () => {
  it("stays between 8 and 14 screen pixels at any zoom", () => {
    expect(connectorSlop(1)).toBe(14);
    // Zoomed in: 14 screen pixels, not 14 board units.
    expect(connectorSlop(4) * 4).toBe(14);
    // Zoomed out: never under 8 screen pixels.
    expect(connectorSlop(0.25) * 0.25).toBe(8);
  });
});
