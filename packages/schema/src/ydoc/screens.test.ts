import { expect, it } from "vitest";
import { createConnector } from "../ops/connector-ops";
import { duplicateNodes } from "../ops/node-ops";
import { BOARD, emptyProject, DESKTOP, MOBILE, testUndo } from "../ops/node-test-utils";
import { adoptIntoSections, createSection } from "../ops/section-ops";
import { createShape, setShapeSemantic } from "../ops/whiteboard-ops";
import {
  addScreenBreakpoint,
  markWireframe,
  setWireframeScreen,
  setShapeLayout,
  wireframeLink,
  setLinkTrigger,
} from "./wireframe-ops";

function setup() {
  const p = emptyProject([DESKTOP, MOBILE]);
  const nodes = p.boards.at(BOARD)!.record("nodes")!;
  const section = createSection(p, BOARD, { x: 0, y: 0, w: 1800, h: 700, name: "Store" });
  markWireframe(p, BOARD, section.id, true);
  function shape(x: number, w: number) {
    const { id } = createShape(p, BOARD, { x, y: 50, w, h: 400, shape: "rect" });
    adoptIntoSections(p, BOARD, [id]);
    return id;
  }
  const source = shape(20, 780);
  const target = shape(830, 780);
  expect(setWireframeScreen(p, BOARD, source, { key: "home" })).toBe(true);
  const group = shape(60, 500);
  setShapeLayout(p, BOARD, group, { layout: { kind: "row" } });
  const block = shape(100, 200);
  setShapeSemantic(p, BOARD, block, "button");
  return { p, nodes, source, target, group, block };
}

it("defaults to the section target and enforces unique keys per breakpoint", () => {
  const { p, nodes, source, target } = setup();
  expect(nodes.at(source)!.y.get("screen")).toEqual({ key: "home", breakpointId: "desktop" });
  expect(setWireframeScreen(p, BOARD, target, { key: " home " })).toBe(false);
  expect(setWireframeScreen(p, BOARD, target, { key: "home", breakpointId: "mobile" })).toBe(true);
  expect(addScreenBreakpoint(p, BOARD, source, "mobile")).toBeUndefined();
});

it("allocates a distinct key for an ordinary board copy", () => {
  const { p, nodes, source } = setup();
  const [copy] = duplicateNodes(p, BOARD, [source]);
  expect(nodes.at(copy!)!.y.get("screen")).toEqual({ key: "home-2", breakpointId: "desktop" });
});

it("duplicates the subtree in one undo step with new ids and scaled horizontal geometry", () => {
  const { p, nodes, source, group, block } = setup();
  const undo = testUndo(p);
  const before = new Set(nodes.ids());
  const copy = addScreenBreakpoint(p, BOARD, source, "mobile")!;
  const fresh = nodes.ids().filter((id) => !before.has(id));
  expect(fresh).toHaveLength(3);
  const child = fresh.find((id) => nodes.at(id)?.get("parentId") === copy)!;
  const leaf = fresh.find((id) => nodes.at(id)?.get("parentId") === child)!;
  const x = nodes.at(copy)!.get("x");
  expect(nodes.get(copy)).toMatchObject({
    screen: { key: "home", breakpointId: "mobile" },
    w: 390,
  });
  expect(nodes.get(child)).toMatchObject({ x: x + 20, w: 250, layout: { kind: "row" } });
  expect(nodes.get(leaf)).toMatchObject({ x: x + 40, w: 100, semantic: "button" });
  expect(nodes.at(block)?.get("parentId")).toBe(group);
  undo.undo();
  expect(nodes.has(copy)).toBe(false);
  undo.destroy();
});

it("only treats a nested block pointing to a different screen as a link", () => {
  const { p, nodes, source, target, block, group } = setup();
  function connect(from = block, to = target) {
    const { id } = createConnector(p, BOARD, {
      start: { nodeId: from, x: 200, y: 80 },
      end: { nodeId: to, x: 830, y: 80 },
    });
    return nodes.at(id)!.y;
  }
  const link = connect();
  expect(wireframeLink(link)).toBeUndefined();
  setWireframeScreen(p, BOARD, target, { key: "cart" });
  expect(wireframeLink(link)).toEqual({ from: "home", to: "cart", trigger: "click" });
  expect(setLinkTrigger(link, "hover")).toBe(true);
  expect(wireframeLink(link)?.trigger).toBe("hover");
  expect(wireframeLink(connect(block, source))).toBeUndefined();
  expect(wireframeLink(connect(group))).toBeUndefined();
  expect(wireframeLink(connect(target, block))).toBeUndefined();
});
