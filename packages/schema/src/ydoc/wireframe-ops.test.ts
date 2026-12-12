import { expect, it } from "vitest";
import * as Y from "yjs";
import { migrateDoc } from "../migrations";
import { BOARD, MOBILE, DESKTOP, emptyProject, testUndo } from "../ops/node-test-utils";
import { createSection } from "../ops/section-ops";
import { createShape } from "../ops/whiteboard-ops";
import { projectDoc } from "./project-doc";
import { markWireframe, readWireframe, updateWireframe } from "./wireframe-ops";

it("marks in one step using project defaults and preserves dormant metadata and children", () => {
  const project = emptyProject([MOBILE, DESKTOP]);
  const rect = { x: 0, y: 0, w: 300, h: 200 };
  const { id } = createSection(project, BOARD, { ...rect, name: "Checkout" });
  const shape = createShape(project, BOARD, { ...rect, shape: "rect" });
  const nodes = project.boards.at(BOARD)!.record("nodes")!;
  const node = nodes.at(id)!.y;
  const undo = testUndo(project);
  expect(markWireframe(project, BOARD, shape.id, true)).toBe(false);
  expect(markWireframe(project, BOARD, id, true)).toBe(true);
  expect(readWireframe(node)).toEqual({
    target: { breakpointId: "mobile" },
    pageKind: "screen",
    brief: "",
    proposals: [],
  });
  undo.undo();
  expect(node.get("role")).toBe("default");
  expect(node.has("wireframe")).toBe(false);
  undo.redo();
  const before = nodes.get(shape.id);
  expect(updateWireframe(project, BOARD, id, { brief: "Checkout", tokenCollections: [] })).toBe(
    true,
  );
  markWireframe(project, BOARD, id, false);
  expect(updateWireframe(project, BOARD, id, { brief: "Lost" })).toBe(false);
  markWireframe(project, BOARD, id, true);
  expect(readWireframe(node)).toMatchObject({ brief: "Checkout", tokenCollections: [] });
  expect(nodes.get(shape.id)).toEqual(before);
  undo.destroy();
});

function fixture() {
  const project = emptyProject();
  const { id } = createSection(project, BOARD, { name: "Cart", x: 0, y: 0, w: 300, h: 200 });
  markWireframe(project, BOARD, id, true);
  const section = (peer = project) => peer.boards.at(BOARD)!.record("nodes")!.at(id)!.y;
  return { project, id, section };
}

const proposal = {
  id: "first",
  label: "A",
  status: "active",
  pages: [],
  createdAt: "2026-01-01T00:00:00Z",
};

it("migrates dormant metadata and proposals without replacing shared types on replay", () => {
  const { project, section, id } = fixture();
  markWireframe(project, BOARD, id, false);
  const old = { ...readWireframe(section()), proposals: [proposal], extra: "preserved" };
  section().set("wireframe", old);
  project.meta.y.set("schemaVersion", 10);
  migrateDoc(project.doc);
  const fields = section().get("wireframe") as Y.Map<unknown>;
  expect(fields).toBeInstanceOf(Y.Map);
  expect(fields.get("proposals")).toBeInstanceOf(Y.Array);
  expect(fields.toJSON()).toEqual(old);
  project.meta.y.set("schemaVersion", 11);
  migrateDoc(project.doc);
  expect(section().get("wireframe")).toBe(fields);
  markWireframe(project, BOARD, id, true);
  expect(readWireframe(section())?.proposals).toEqual([proposal]);
});

it.each(["dataset", "proposal"])(
  "merges a brief with a concurrent %s edit on both peers",
  (edit) => {
    const { project, section, id } = fixture();
    const other = projectDoc(new Y.Doc());
    Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(project.doc));
    updateWireframe(project, BOARD, id, { brief: "Two steps" });
    if (edit === "dataset") {
      updateWireframe(other, BOARD, id, { dataset: { price: 42 } });
    } else {
      const fields = section(other).get("wireframe") as Y.Map<unknown>;
      const proposals = fields.get("proposals") as Y.Array<unknown>;
      other.doc.transact(() => proposals.push([proposal]), "agent");
    }
    const left = Y.encodeStateAsUpdate(project.doc);
    const right = Y.encodeStateAsUpdate(other.doc);
    Y.applyUpdate(project.doc, right);
    Y.applyUpdate(other.doc, left);
    expect(readWireframe(section())).toMatchObject({
      brief: "Two steps",
      ...(edit === "dataset" ? { dataset: { price: 42 } } : { proposals: [proposal] }),
    });
    expect(readWireframe(section(other))).toEqual(readWireframe(section()));
  },
);

it("limits serialized UTF-8 data to 64 KiB and allows clearing it", () => {
  const { project, section, id } = fixture();
  const value = "é".repeat((65536 - JSON.stringify({ value: "" }).length) / 2);
  const save = (dataset?: Record<string, unknown>) =>
    updateWireframe(project, BOARD, id, { dataset });
  expect(save({ value })).toBe(true);
  expect(save({ value: value + "x" })).toBe(false);
  expect(readWireframe(section())?.dataset).toEqual({ value });
  expect(save()).toBe(true);
  expect(readWireframe(section())).not.toHaveProperty("dataset");
});
