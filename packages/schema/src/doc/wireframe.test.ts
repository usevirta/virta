import { expect, it } from "vitest";
import { BOARD, emptyProject, testUndo } from "../ops/node-test-utils";
import { createShape, setShapeSemantic } from "../ops/whiteboard-ops";
import { WireframeBlock } from "./wireframe";

it("matches the closed catalogue in 11, in group order", () => {
  expect(WireframeBlock.options).toEqual([
    "heading",
    "paragraph",
    "text",
    "icon",
    "image",
    "avatar",
    "video",
    "chart",
    "map",
    "button",
    "input",
    "search",
    "select",
    "checkbox",
    "radio",
    "toggle",
    "card",
    "list",
    "table",
    "badge",
    "divider",
    "nav",
    "sidebar",
    "footer",
    "hero",
    "tabs",
    "breadcrumb",
    "pagination",
    "modal",
  ]);
  expect(WireframeBlock.safeParse("container").success).toBe(false);
});

it("clears the optional block type and restores it on undo", () => {
  const project = emptyProject();
  const { id } = createShape(project, BOARD, { x: 0, y: 0, w: 100, h: 50, shape: "rect" });
  const node = project.boards.at(BOARD)!.record("nodes")!.at(id)!.y;
  setShapeSemantic(project, BOARD, id, "button");
  const undo = testUndo(project);
  expect(setShapeSemantic(project, BOARD, id, null)).toBe(true);
  expect(node.has("semantic")).toBe(false);
  undo.undo();
  expect(node.get("semantic")).toBe("button");
  undo.destroy();
});
