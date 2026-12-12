import {
  createSection,
  createShape,
  markWireframe,
  setShapeLayout,
  readBoardNodes,
} from "@virta/schema/ops";
import { BOARD, emptyProject } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { indexNodes, subtreeOf } from "../selection/board-nodes";
import { pickTarget, placeInSection, transformSetOf } from "./group-ops";

it("picks nested blocks directly and moves them with their container without reflow on resize", () => {
  const project = emptyProject();
  const section = createSection(project, BOARD, { name: "Store", x: 0, y: 0, w: 800, h: 600 });
  markWireframe(project, BOARD, section.id, true);
  const place = (x: number, w: number) =>
    placeInSection(project, BOARD, () =>
      createShape(project, BOARD, { x, y: x, w, h: w, shape: "rect" }),
    ).id;
  const container = place(10, 400);
  setShapeLayout(project, BOARD, container, { layout: { kind: "column" } });
  const child = place(40, 100);
  const index = indexNodes(readBoardNodes(project, BOARD));
  expect(pickTarget(index, child, [container])).toBe(child);
  expect(subtreeOf(index, [container])).toEqual(new Set([container, child]));
  expect(transformSetOf(index, [container])).toEqual(new Set([container]));
});
