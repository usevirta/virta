import { expect, it } from "vitest";
import { ShapeNode, transact, WireframeLayout } from "../index";
import { migrateDoc } from "../migrations";
import { markWireframe, setShapeLayout } from "../ydoc/wireframe-ops";
import { moveNodes } from "./node-ops";
import { BOARD, emptyProject } from "./node-test-utils";
import { adoptIntoSections, createSection } from "./section-ops";
import { createShape } from "./whiteboard-ops";

function fixture() {
  const p = emptyProject();
  const section = createSection(p, BOARD, { x: 0, y: 0, w: 800, h: 800, name: "Checkout" });
  markWireframe(p, BOARD, section.id, true);
  function shape(x: number, w: number) {
    const { id } = createShape(p, BOARD, { x, y: x, w, h: w, shape: "rect" });
    adoptIntoSections(p, BOARD, [id]);
    return p.boards.at(BOARD)!.record("nodes")!.at(id)!.y;
  }
  return { p, shape, section };
}

it("adopts fully enclosed drops into the innermost container and moves descendants once", () => {
  const { p, shape, section } = fixture();
  const screen = shape(10, 600);
  transact(p.doc, "user", () => screen.set("screen", { key: "main", breakpointId: "desktop" }));
  const row = shape(50, 300);
  expect(row.get("parentId")).toBe(screen.get("id"));
  const rowId = ShapeNode.parse(row.toJSON()).id;
  expect(setShapeLayout(p, BOARD, rowId, { layout: { kind: "row", gap: 16 }, repeat: 3 })).toBe(
    true,
  );
  const child = shape(75, 100);
  const childId = ShapeNode.parse(child.toJSON()).id;
  expect(child.get("parentId")).toBe(rowId);
  const screenId = ShapeNode.parse(screen.toJSON()).id;
  moveNodes(p, BOARD, [screenId], 10, 10);
  expect(child.get("x")).toBe(85);
  expect(row.get("x")).toBe(60);
  for (const [dx, parent] of [
    [200, screenId],
    [300, section.id],
    [300, undefined],
  ] as const) {
    moveNodes(p, BOARD, [childId], dx, 0);
    adoptIntoSections(p, BOARD, [childId]);
    expect(child.get("parentId")).toBe(parent);
  }
});

it("validates layout and repeat and releases children when layout is removed", () => {
  const { p, shape, section } = fixture();
  const row = shape(50, 300);
  const id = ShapeNode.parse(row.toJSON()).id;
  expect(WireframeLayout.safeParse({ kind: "column", columns: 2 }).success).toBe(false);
  expect(setShapeLayout(p, BOARD, id, { repeat: 1 })).toBe(false);
  expect(setShapeLayout(p, BOARD, id, { layout: { kind: "grid", columns: 2 } })).toBe(true);
  const child = shape(75, 100);
  expect(child.get("parentId")).toBe(id);
  setShapeLayout(p, BOARD, id, { layout: undefined });
  expect(child.get("parentId")).toBe(section.id);
  transact(p.doc, "system", () => {
    row.set("layout", { kind: "stack", columns: 2, padding: 12 });
    p.doc.getMap("meta").set("schemaVersion", 12);
  });
  migrateDoc(p.doc);
  expect(row.get("layout")).toEqual({ kind: "stack", padding: 12 });
});
