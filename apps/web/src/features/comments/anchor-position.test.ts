import { NodeId, Vid, type Anchor } from "@virta/schema";
import { BOARD } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { anchorPosition, makeAnchor, pinCamera } from "./anchor-position";

const id = NodeId.parse("frame0000001");
const box = { x: 100, y: 50, w: 200, h: 100, rotation: 0, type: "frame" as const };
const nodes = [{ id, box, locked: false, parentId: undefined }];
const boxes = new Map([[id, box]]);
const point = (a: Anchor) => anchorPosition(a, boxes, () => undefined)?.point;
const boardId = BOARD;
it("places board, node and area anchors in board coordinates", () => {
  expect(point({ kind: "board", boardId, x: -3, y: 8 })).toEqual({ x: -3, y: 8 });
  expect(point({ kind: "node", boardId, nodeId: id, rx: 0.5, ry: 0.1 })).toEqual({ x: 200, y: 60 });
  const rect = { x: 4, y: 12, w: 36, h: 48 };
  expect(point({ kind: "area", boardId, rect })).toEqual({ x: 40, y: 12 });
  expect(point({ kind: "area", boardId, frameId: id, rect })).toEqual({ x: 140, y: 62 });
});
it("resolves the picked vid and distinguishes unavailable measurements from a lost element", async () => {
  const p = { x: 140, y: 80 };
  const vid = Vid.parse("button01");
  const a = await makeAnchor(
    boardId,
    nodes,
    p,
    p,
    1,
    new Map([[id, () => Promise.resolve({ vid, rect: { x: 10, y: 20, width: 60, height: 40 } })]]),
  );
  expect(a).toMatchObject({ kind: "element", rx: 0.5, ry: 0.25, fallback: { x: 40, y: 30 } });
  expect(
    anchorPosition(a, boxes, () => ({ [vid]: [{ x: 20, y: 60, width: 100, height: 20 }] }))?.point,
  ).toEqual({ x: 170, y: 115 });
  expect(anchorPosition(a, boxes, () => ({}))).toEqual({ point: p, missing: true });
  expect(anchorPosition(a, boxes, () => undefined)).toEqual({ point: p, missing: false });
  expect(anchorPosition(a, new Map(), () => undefined)).toBeNull();
});
it("normalizes reverse drags and stores cross-frame areas on the board", async () => {
  const start = { x: 140, y: 80 };
  expect(await makeAnchor(boardId, nodes, start, { x: 110, y: 60 }, 1, new Map())).toMatchObject({
    kind: "area",
    frameId: id,
    rect: { x: 10, y: 10, w: 30, h: 20 },
  });
  expect(await makeAnchor(boardId, nodes, start, { x: 1, y: 5 }, 1, new Map())).toEqual({
    kind: "area",
    boardId,
    rect: { x: 1, y: 5, w: 139, h: 75 },
  });
});

it("centres an offscreen pin and fits its surroundings on a narrow canvas", () => {
  expect(pinCamera({ x: -800, y: 500 }, { width: 444, height: 600 })).toEqual({
    zoom: 0.5,
    x: 622,
    y: 50,
  });
});

it("maps a scrolled viewport pick to document space and follows later scrolling", async () => {
  const vid = Vid.parse("button01");
  const p = { x: 140, y: 80 };
  const pick = () => Promise.resolve({ vid, rect: { x: 10, y: 20, width: 60, height: 40 } });
  const a = await makeAnchor(boardId, nodes, p, p, 0.5, new Map([[id, pick]]), { x: 10, y: 100 });
  expect(a).toMatchObject({ kind: "element", rx: 0.5, ry: 0.25, fallback: { x: 50, y: 130 } });
  const rects = () => ({ [vid]: [{ x: 20, y: 160, width: 60, height: 40 }] });
  expect(anchorPosition(a, boxes, rects, { x: 10, y: 120 })?.point).toEqual({ x: 140, y: 100 });
  expect(anchorPosition(a, boxes, () => ({}), { x: 10, y: 120 })).toEqual({
    point: { x: 140, y: 60 },
    missing: true,
  });
});
