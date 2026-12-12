import { expect, it } from "vitest";
import {
  AssetId,
  addComponent,
  addNode,
  Collection,
  Component,
  LibraryId,
  newId,
  type Node,
  type NodeId,
  type ShapeNode,
} from "../index";
import { BOARD, DESKTOP, MOBILE, emptyProject } from "../ops/node-test-utils";
import { markWireframe, updateWireframe } from "../ydoc/wireframe-ops";
import { buildWireframeReadModel } from "./read-model";

const libraryId = LibraryId.parse("b5b62077-5a3d-416f-8569-11b82c83f029");
const base = { x: 100, y: 200, w: 800, h: 600, rotation: 0, locked: false };
function fixture() {
  const project = emptyProject([MOBILE, DESKTOP]);
  const add = (node: Node) => addNode(project, BOARD, node, "system").id;
  const section = add({
    ...base,
    id: newId<"NodeId">(),
    type: "section",
    role: "default",
    name: "Store",
    fill: "#fff",
  });
  markWireframe(project, BOARD, section, true);
  function shape(parentId: NodeId, fields: Partial<ShapeNode>) {
    return add({
      ...base,
      id: newId<"NodeId">(),
      type: "shape",
      shape: "rect",
      parentId,
      fill: "#fff",
      stroke: "#000",
      strokeWidth: 1,
      ...fields,
    });
  }
  return { project, section, add, shape };
}

it("groups sketches, flattens groups, orders nested children and reads links by endpoints", () => {
  const { project, section, add, shape } = fixture();
  const home = shape(section, { x: 120, y: 220, screen: { key: "Home", breakpointId: "mobile" } });
  const cart = shape(section, { screen: { key: "Cart", breakpointId: "mobile" } });
  const wide = shape(section, { screen: { key: "Home", breakpointId: "desktop" } });
  const row = shape(home, { x: 130, y: 240, layout: { kind: "row" } });
  const card = shape(row, {
    x: 250,
    y: 250,
    layout: { kind: "column", gap: 8 },
    semantic: "card",
    repeat: 4,
  });
  const group = add({ ...base, id: newId<"NodeId">(), type: "group", parentId: row });
  const image = add({
    ...base,
    id: newId<"NodeId">(),
    type: "image",
    assetId: AssetId.parse(crypto.randomUUID()),
    parentId: group,
    x: 140,
    y: 280,
  });
  const component = Component.parse({
    id: newId(),
    tag: "app-buy",
    name: "Buy",
    props: [],
    slots: [{ name: "icon" }],
    variants: [{ name: "size", values: ["sm"] }],
    encapsulation: "light",
  });
  const buy = shape(card, {
    x: 254,
    y: 300,
    semantic: "button",
    component: { libraryId, componentId: component.id, attrs: { size: "sm" } },
  });
  const title = add({
    ...base,
    id: newId<"NodeId">(),
    type: "text",
    parentId: card,
    x: 260,
    y: 255,
    text: "{{user.name}} / {{user.name}}",
    fontSize: 12,
    align: "left",
  });
  add({
    ...base,
    id: newId<"NodeId">(),
    type: "sticky",
    parentId: section,
    color: "yellow",
    text: "Add item",
    annotates: buy,
  });
  add({
    ...base,
    id: newId<"NodeId">(),
    type: "sticky",
    parentId: home,
    color: "yellow",
    text: "General",
  });
  const connectorId = add({
    ...base,
    id: newId<"NodeId">(),
    type: "connector",
    start: { nodeId: buy, x: 0, y: 0 },
    end: { nodeId: cart, x: 0, y: 0 },
    style: "straight",
    startCap: "none",
    endCap: "arrow",
    stroke: "#000",
    dashed: false,
    label: "Order",
    trigger: "press",
  });
  updateWireframe(project, BOARD, section, {
    brief: "Checkout",
    libraries: [libraryId],
    dataset: { user: { name: "Ada" } },
  });
  const model = buildWireframeReadModel(project, section, {
    linked: [{ ...component, libraryId }],
  });
  expect(model).toMatchObject({
    section: { id: section, name: "Store" },
    brief: "Checkout",
    dataset: { user: { name: "Ada" } },
    screens: [
      {
        key: "Home",
        sketches: [
          {
            breakpointId: "mobile",
            root: {
              id: home,
              kind: "screen",
              x: 20,
              y: 20,
              children: [
                {
                  id: row,
                  kind: "container",
                  x: 10,
                  y: 20,
                  children: [
                    { id: image, kind: "image", x: 10, y: 40 },
                    {
                      id: card,
                      semantic: "card",
                      layout: { kind: "column", gap: 8 },
                      repeat: 4,
                      x: 120,
                      y: 10,
                      children: [
                        {
                          id: title,
                          kind: "text",
                          text: "{{user.name}} / {{user.name}}",
                          placeholders: ["user.name"],
                          x: 10,
                          y: 5,
                        },
                        {
                          id: buy,
                          kind: "block",
                          component: { tag: "app-buy", attrs: { size: "sm" } },
                          notes: ["Add item"],
                          x: 4,
                          y: 50,
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          },
          { breakpointId: "desktop", root: { id: wide } },
        ],
      },
      { key: "Cart", sketches: [{ root: { id: cart } }] },
    ],
    links: [
      {
        connectorId,
        from: { screenKey: "Home", blockId: buy },
        toScreenKey: "Cart",
        trigger: "press",
        label: "Order",
      },
    ],
    notes: ["General"],
    components: [{ tag: "app-buy", slots: ["icon"], variants: [{ name: "size", values: ["sm"] }] }],
  });
  expect(
    model.screens[0]?.sketches[0]?.root.children?.[0]?.children?.[1]?.children?.[1],
  ).not.toHaveProperty("semantic");
});

it("uses the section as main at target, with grid and stack order and missing references", () => {
  const { project, section, shape, add } = fixture();
  updateWireframe(project, BOARD, section, {
    target: { breakpointId: "desktop" },
    pageKind: "fragment",
  });
  const grid = shape(section, { layout: { kind: "grid", columns: 2 } });
  const stack = shape(grid, { layout: { kind: "stack" }, y: 350 });
  const right = shape(grid, { x: 220 });
  const left = shape(grid, { x: 150 });
  const id = newId<"ComponentId">();
  addComponent(
    project,
    { id, name: "Local", tag: "app-local", props: [], slots: [], encapsulation: "light" },
    "system",
  );
  shape(stack, { x: 220, component: { libraryId, componentId: id } });
  shape(stack, { x: 150, component: { libraryId, componentId: newId<"ComponentId">() } });
  add({
    ...base,
    id: newId<"NodeId">(),
    type: "sticky",
    color: "yellow",
    parentId: section,
    text: "Orphan",
    annotates: newId<"NodeId">(),
  });
  expect(buildWireframeReadModel(project, section)).toMatchObject({
    pageKind: "fragment",
    notes: ["Orphan"],
    screens: [
      {
        key: "main",
        sketches: [
          {
            breakpointId: "desktop",
            root: {
              id: section,
              x: 0,
              y: 0,
              children: [
                {
                  id: grid,
                  children: [
                    { id: left },
                    { id: right },
                    {
                      id: stack,
                      children: [
                        { component: { tag: "app-local", attrs: {} } },
                        { component: { missing: true } },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
    ],
  });
});

it("uses collection names, CSS overrides and explicit empty selection, and rejects dormant sections", () => {
  const { project, section } = fixture();
  const mode = newId();
  const variable = newId();
  const collection = Collection.parse({
    id: newId(),
    name: "Brand",
    defaultModeId: mode,
    modes: [{ id: mode, name: "Light" }],
    variables: {
      [variable]: {
        id: variable,
        name: "Brand/Color",
        cssName: "accent",
        type: "color",
        values: { [mode]: "#fff" },
      },
    },
  });
  project.tokens.record("collections")!.set(collection.id, collection, "system");
  expect(buildWireframeReadModel(project, section).tokens).toEqual([
    { collection: "Brand", cssNames: ["--accent"] },
  ]);
  updateWireframe(project, BOARD, section, { tokenCollections: [] });
  expect(buildWireframeReadModel(project, section).tokens).toEqual([]);
  markWireframe(project, BOARD, section, false);
  expect(() => buildWireframeReadModel(project, section)).toThrowError(
    expect.objectContaining({ code: "validation" }),
  );
});

it("accepts 128 levels below a screen and rejects deeper trees with a validation error", () => {
  const { project, section, shape } = fixture();
  let parent = section;
  for (let i = 0; i < 128; i++) parent = shape(parent, {});
  expect(buildWireframeReadModel(project, section).screens).toHaveLength(1);
  shape(parent, {});
  expect(() => buildWireframeReadModel(project, section)).toThrowError(
    expect.objectContaining({
      code: "validation",
      issues: [expect.objectContaining({ code: "too_deep" })],
    }),
  );
});
