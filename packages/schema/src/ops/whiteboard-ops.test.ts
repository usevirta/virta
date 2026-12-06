import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { Node, NodeId, projectDoc, projectDocToJSON, type ProjectDocAccessor } from "../index";
import { duplicateNodes } from "./node-ops";
import { BOARD, emptyProject, projectWith } from "./node-test-utils";
import {
  createShape,
  createSticky,
  createText,
  nodeText,
  readNodeText,
  setWhiteboardFields,
  stickyColorOf,
} from "./whiteboard-ops";
import { readZOrder } from "./z-order";

const USER = "6f1c2b9e-1d2a-4c3b-8e4f-5a6b7c8d9e0f";

const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");
const map = (project: ProjectDocAccessor, id: NodeId) => nodes(project)?.at(id)?.y;

/** Two peers that start from the same document. */
function fork(seed: ProjectDocAccessor): [ProjectDocAccessor, ProjectDocAccessor] {
  const pair = [new Y.Doc(), new Y.Doc()].map((doc) => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed.doc));
    return projectDoc(doc);
  });
  return [pair[0] as ProjectDocAccessor, pair[1] as ProjectDocAccessor];
}

function sync(a: ProjectDocAccessor, b: ProjectDocAccessor) {
  const toB = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc));
  const toA = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc));
  Y.applyUpdate(b.doc, toB);
  Y.applyUpdate(a.doc, toA);
}

describe("whiteboard nodes", () => {
  it("creates a sticky on top with a shared text, the default color and its author", () => {
    const project = emptyProject();
    const sticky = createSticky(project, BOARD, { x: 10, y: 20, w: 300, h: 260, author: USER });
    expect(sticky).toMatchObject({ type: "sticky", color: "yellow", author: USER, text: "" });
    expect(map(project, sticky.id)?.get("text")).toBeInstanceOf(Y.Text);
    expect(readZOrder(project, BOARD)).toEqual([sticky.id]);
    expect(() => projectDocToJSON(project.doc)).not.toThrow();
  });

  it("drops an author that is not a user id (an agent, a guest without account)", () => {
    const project = emptyProject();
    const sticky = createSticky(project, BOARD, { x: 0, y: 0, w: 1, h: 1, author: "agent-1" });
    expect(sticky.author).toBeUndefined();
  });

  it("creates text and every shape kind; only rectangles get a radius", () => {
    const project = emptyProject();
    const text = createText(project, BOARD, { x: 0, y: 0, w: 420, h: 45 });
    expect(text).toMatchObject({ type: "text", fontSize: 32, align: "left", text: "" });
    expect(nodeText(project, BOARD, text.id)).toBeInstanceOf(Y.Text);
    for (const kind of ["rect", "ellipse", "diamond", "triangle"] as const) {
      const shape = createShape(project, BOARD, { x: 0, y: 0, w: 240, h: 160, shape: kind });
      expect(shape).toMatchObject({ shape: kind, strokeWidth: 3, text: "" });
      expect(shape.radius).toBe(kind === "rect" ? 18 : undefined);
      expect(map(project, shape.id)?.get("text")).toBeInstanceOf(Y.Text);
    }
  });

  it("sets only the fields of the node's type, with valid values", () => {
    const project = emptyProject();
    const sticky = createSticky(project, BOARD, { x: 0, y: 0, w: 1, h: 1 });
    const shape = createShape(project, BOARD, { x: 0, y: 0, w: 1, h: 1, shape: "rect" });
    expect(setWhiteboardFields(project, BOARD, sticky.id, { color: "pink", fill: "#000" })).toBe(
      true,
    );
    expect(map(project, sticky.id)?.get("color")).toBe("pink");
    expect(map(project, sticky.id)?.has("fill")).toBe(false);
    expect(setWhiteboardFields(project, BOARD, shape.id, { strokeWidth: -1 })).toBe(false);
    expect(setWhiteboardFields(project, BOARD, shape.id, { shape: "triangle", fill: "#111" })).toBe(
      true,
    );
    expect(nodes(project)?.get(shape.id)).toMatchObject({ shape: "triangle", fill: "#111" });
  });

  it("reads a color outside the palette as the default without writing", () => {
    expect(stickyColorOf("#ffe58a")).toBe("yellow");
    expect(stickyColorOf("violet")).toBe("violet");
  });

  it("keeps the shared text when a node is duplicated", () => {
    const project = emptyProject();
    const sticky = createSticky(project, BOARD, { x: 0, y: 0, w: 1, h: 1, text: "Ship it" });
    const [copy] = duplicateNodes(project, BOARD, [sticky.id]);
    const copied = copy === undefined ? undefined : map(project, copy);
    expect(copied?.get("text")).toBeInstanceOf(Y.Text);
    expect(copied ? readNodeText(copied) : null).toBe("Ship it");
  });
});

describe("legacy whiteboard text", () => {
  it("reads a plain stored text but offers no shared text to edit", () => {
    const id = NodeId.parse("stick0000001");
    const project = projectWith([
      Node.parse({
        id,
        type: "text",
        x: 0,
        y: 0,
        w: 10,
        h: 10,
        rotation: 0,
        locked: false,
        text: "",
        fontSize: 16,
        align: "left",
      }),
    ]);
    // Older writers stored the text as a plain value.
    map(project, id)?.set("text", "legacy");
    const node = map(project, id);
    expect(node ? readNodeText(node) : null).toBe("legacy");
    expect(node?.get("text")).toBe("legacy");
    // Clients only read it: the server shares it (migration version 5), never an editor.
    expect(nodeText(project, BOARD, id)).toBeNull();
    expect(node?.get("text")).toBe("legacy");
  });
});

describe("concurrent whiteboard edits", () => {
  it("merges two peers typing in the same sticky", () => {
    const seed = emptyProject();
    const sticky = createSticky(seed, BOARD, { x: 0, y: 0, w: 1, h: 1, text: "note" });
    const [a, b] = fork(seed);
    nodeText(a, BOARD, sticky.id)?.insert(0, "A ");
    nodeText(b, BOARD, sticky.id)?.insert(4, " B");
    sync(a, b);
    const textA = readNodeText(map(a, sticky.id) as Y.Map<unknown>);
    expect(textA).toBe("A note B");
    expect(readNodeText(map(b, sticky.id) as Y.Map<unknown>)).toBe(textA);
  });

  it("merges different fields set at once and resolves the same field to one value", () => {
    const seed = emptyProject();
    const shape = createShape(seed, BOARD, { x: 0, y: 0, w: 1, h: 1, shape: "rect" });
    const [a, b] = fork(seed);
    setWhiteboardFields(a, BOARD, shape.id, { fill: "#111", stroke: "#222" });
    setWhiteboardFields(b, BOARD, shape.id, { strokeWidth: 6, stroke: "#333" });
    sync(a, b);
    const left = nodes(a)?.get(shape.id);
    expect(left).toMatchObject({ fill: "#111", strokeWidth: 6 });
    expect(["#222", "#333"]).toContain(left?.type === "shape" ? left.stroke : null);
    expect(nodes(b)?.get(shape.id)).toEqual(left);
  });

  it("keeps a peer's typing when the other recolors the sticky", () => {
    const seed = emptyProject();
    const sticky = createSticky(seed, BOARD, { x: 0, y: 0, w: 1, h: 1 });
    const [a, b] = fork(seed);
    nodeText(a, BOARD, sticky.id)?.insert(0, "hello");
    setWhiteboardFields(b, BOARD, sticky.id, { color: "blue" });
    sync(a, b);
    for (const peer of [a, b]) {
      expect(nodes(peer)?.get(sticky.id)).toMatchObject({ text: "hello", color: "blue" });
    }
  });
});
