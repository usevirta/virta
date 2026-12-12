import { expect, it } from "vitest";
import { markWireframe, setAnnotation, setShapeLayout } from "../ydoc/wireframe-ops";
import { deleteNodes, duplicateNodes } from "./node-ops";
import { BOARD, emptyProject, testUndo } from "./node-test-utils";
import { adoptIntoSections, createSection } from "./section-ops";
import { createShape, createSticky, setShapeSemantic } from "./whiteboard-ops";

it("keeps even a nested annotation as a general note and undoes the cascade together", () => {
  const p = emptyProject();
  const section = createSection(p, BOARD, { x: 0, y: 0, w: 800, h: 600, name: "Checkout" });
  markWireframe(p, BOARD, section.id, true);
  const target = createShape(p, BOARD, { x: 20, y: 20, w: 400, h: 300, shape: "rect" });
  const note = createSticky(p, BOARD, {
    x: 40,
    y: 40,
    w: 100,
    h: 100,
    text: "Disabled until valid",
  });
  adoptIntoSections(p, BOARD, [target.id]);
  expect(setAnnotation(p, BOARD, note.id, target.id)).toBe(false);
  setShapeLayout(p, BOARD, target.id, { layout: { kind: "stack" } });
  adoptIntoSections(p, BOARD, [note.id]);
  expect(setAnnotation(p, BOARD, note.id, target.id)).toBe(true);
  const nodes = p.boards.at(BOARD)!.record("nodes")!;
  const undo = testUndo(p);
  expect(deleteNodes(p, BOARD, [target.id])).toEqual([target.id]);
  expect(nodes.get(note.id)).toMatchObject({ parentId: section.id, text: note.text });
  expect(nodes.at(note.id)?.y.has("annotates")).toBe(false);
  undo.undo();
  expect(nodes.get(note.id)).toMatchObject({ parentId: target.id, annotates: target.id });
  undo.destroy();
});

it("keeps links local to a section and remaps them when duplicating the section", () => {
  const p = emptyProject();
  const box = { x: 10, y: 10, w: 100, h: 100 };
  const block = createShape(p, BOARD, { ...box, shape: "rect" });
  setShapeSemantic(p, BOARD, block.id, "button");
  const area = createSection(p, BOARD, { x: 0, y: 0, w: 600, h: 500, name: "Login" });
  markWireframe(p, BOARD, area.id, true);
  const note = createSticky(p, BOARD, { ...box, x: 200 });
  expect(setAnnotation(p, BOARD, note.id, block.id)).toBe(true);
  const [copy] = duplicateNodes(p, BOARD, [area.id]);
  expect(copy).toBeDefined();
  const nodes = p.boards.at(BOARD)!.record("nodes")!;
  const children = nodes.ids().filter((id) => nodes.at(id)?.get("parentId") === copy);
  const target = children.find((id) => nodes.at(id)?.get("type") === "shape")!;
  const sticky = children.find((id) => nodes.at(id)?.get("type") === "sticky")!;
  expect(nodes.get(sticky)).toMatchObject({ annotates: target });
  expect(setAnnotation(p, BOARD, note.id, target)).toBe(false);
  deleteNodes(p, BOARD, [block.id]);
  expect(nodes.at(note.id)?.y.has("annotates")).toBe(false);
  expect(nodes.get(sticky)).toMatchObject({ annotates: target });
});
