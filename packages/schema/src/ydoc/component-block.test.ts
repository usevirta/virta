import { expect, it } from "vitest";
import { LibraryId, newId, transact, createComponent } from "../index";
import { BOARD, emptyProject } from "../ops/node-test-utils";
import { createSection } from "../ops/section-ops";
import {
  blockSemantic,
  createComponentBlock,
  markWireframe,
  resolveBlockComponent,
  setBlockAttribute,
} from "./wireframe-ops";

it("scopes blocks to their library, suppresses semantic and reports deleted masters", () => {
  const project = emptyProject();
  const libraryId = LibraryId.parse("6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10");
  const ref = { libraryId, componentId: newId<"ComponentId">() };
  createComponent(
    project,
    {
      id: ref.componentId,
      tag: "app-btn",
      name: "Button",
      variants: [{ name: "size", values: ["sm", "lg"] }],
      props: [
        { name: "count", type: "number" },
        { name: "enabled", type: "boolean" },
        { name: "tone", type: "enum", options: ["dark"] },
      ],
    },
    {},
    "user",
  );
  const local = resolveBlockComponent(project, libraryId, [], ref);
  expect(local.missing).toBe(false);
  if (local.missing) throw new Error("Missing project component");
  const at = { x: 150, y: 100 };
  const section = createSection(project, BOARD, { x: 0, y: 0, w: 400, h: 300, name: "Cart" });
  expect(createComponentBlock(project, BOARD, at, ref, local.component)).toBeUndefined();
  markWireframe(project, BOARD, section.id, true);
  const id = createComponentBlock(project, BOARD, at, ref, local.component)!;
  const node = project.boards.at(BOARD)!.record("nodes")!.at(id)!.y;
  transact(project.doc, "user", () => node.set("semantic", "button"));
  expect(blockSemantic(node)).toBeUndefined();
  expect(setBlockAttribute(node, local.component, "size", "sm")).toBe(true);
  const set = (name: string, value: string | null) =>
    setBlockAttribute(node, local.component, name, value);
  expect(set("size", null)).toBe(false);
  expect(set("tone", "other")).toBe(false);
  expect(set("enabled", "false")).toBe(false);
  expect(set("count", "0x12")).toBe(false);
  expect(set("count", "1e999")).toBe(false);
  expect(node.get("component")).toEqual({ ...ref, attrs: { size: "sm" } });
  expect(set("count", "-1.25")).toBe(true);
  expect(set("enabled", "")).toBe(true);
  expect(set("enabled", null)).toBe(true);
  expect(set("tone", "dark")).toBe(true);
  const linkedId = LibraryId.parse("0b6a3c1d-2e4f-4a5b-9c6d-7e8f9a0b1c2d");
  const linked = [{ ...local.component, libraryId: linkedId, tag: "acme-btn" }];
  const linkedRef = { ...ref, libraryId: linkedId };
  expect(resolveBlockComponent(project, libraryId, linked, linkedRef).component?.tag).toBe(
    "acme-btn",
  );
  expect(resolveBlockComponent(project, libraryId, [], linkedRef).missing).toBe(true);
  expect(resolveBlockComponent(project, "other", [], ref).missing).toBe(true);
  transact(project.doc, "user", () =>
    project.library.record("components")!.y.delete(ref.componentId),
  );
  expect(resolveBlockComponent(project, libraryId, [], ref).missing).toBe(true);
});
