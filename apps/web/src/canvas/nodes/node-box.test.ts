import { NodeId } from "@virta/schema";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import {
  contentBounds,
  MAX_COORD,
  MAX_SIZE,
  readNodeBox,
  rotatedBounds,
  sameBox,
} from "./node-box";

const nodes = (ids: string[]) => {
  const project = projectWith(ids.map((id, i) => frame(id, { x: i * 1000, y: 0 })));
  const record = project.boards.at(BOARD)?.record("nodes");
  return ids.flatMap((id) => record?.at(NodeId.parse(id))?.y ?? []);
};

describe("readNodeBox", () => {
  it("reads the geometry of a node and defaults a bad rotation to zero", () => {
    const [first] = nodes(["frame0000001"]);
    expect(first && readNodeBox(first)).toMatchObject({
      type: "frame",
      w: 400,
      h: 300,
      rotation: 0,
    });
    first?.set("rotation", "spin");
    expect(first && readNodeBox(first)?.rotation).toBe(0);
  });

  it("rejects nodes with invalid geometry", () => {
    const [first] = nodes(["frame0000001"]);
    first?.set("w", -5);
    expect(first && readNodeBox(first)).toBeNull();
  });
});

describe("render limits", () => {
  it("clamps huge finite geometry and folds the rotation", () => {
    const [first] = nodes(["frame0000001"]);
    first?.set("x", -1e300);
    first?.set("y", 1e30);
    first?.set("w", 1e200);
    first?.set("h", 1e9);
    first?.set("rotation", 1e15 + 90);
    const box = first && readNodeBox(first);
    expect(box).toMatchObject({ x: -MAX_COORD, y: MAX_COORD, w: MAX_SIZE, h: MAX_SIZE });
    expect(Math.abs(box?.rotation ?? 999)).toBeLessThan(360);
    const bounds = first && contentBounds([first]);
    for (const value of Object.values(bounds ?? {})) {
      expect(Math.abs(value)).toBeLessThanOrEqual(MAX_COORD + 2 * MAX_SIZE);
    }
  });
});

describe("sameBox", () => {
  it("compares every drawn field", () => {
    const box = { type: "frame", x: 0, y: 0, w: 1, h: 1, rotation: 0 } as const;
    expect(sameBox(box, { ...box })).toBe(true);
    expect(sameBox(box, { ...box, x: 1 })).toBe(false);
    expect(sameBox(box, null)).toBe(false);
    expect(sameBox(null, null)).toBe(true);
  });
});

describe("bounds", () => {
  it("rotates around the center", () => {
    const rect = rotatedBounds({ x: 0, y: 0, w: 200, h: 100, rotation: 90 });
    expect(rect.x).toBeCloseTo(50);
    expect(rect.y).toBeCloseTo(-50);
    expect(rect.w).toBeCloseTo(100);
    expect(rect.h).toBeCloseTo(200);
  });

  it("unions every node and is null for an empty board", () => {
    expect(contentBounds(nodes(["frame0000001", "frame0000002"]))).toEqual({
      x: 0,
      y: 0,
      w: 1400,
      h: 300,
    });
    expect(contentBounds([])).toBeNull();
  });
});
