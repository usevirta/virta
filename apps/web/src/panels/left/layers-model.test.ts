import { NodeId } from "@virta/schema";
import { BOARD, frame, group, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import {
  ancestorsOf,
  dropPlace,
  flattenLayers,
  indexLayers,
  readLayers,
  ROW_HEIGHT,
  rowWindow,
  VIRTUALIZE_AFTER,
  type Layer,
} from "./layers-model";

const id = (value: string) => NodeId.parse(value);
const layer = (value: string, parentId?: string): Layer => ({
  id: id(value),
  type: "frame",
  locked: false,
  ...(parentId === undefined ? {} : { parentId }),
});
const ids = (rows: { layer: Layer }[]) => rows.map((row) => row.layer.id);

describe("readLayers", () => {
  it("reads nodes in z-order with their name, lock and parent", () => {
    const project = projectWith([
      group("group0000001"),
      frame("frame0000001", { name: "Hero", locked: true, parentId: id("group0000001") }),
    ]);
    expect(readLayers(project, BOARD)).toMatchObject([
      { id: "group0000001", type: "group", locked: false },
      { id: "frame0000001", name: "Hero", locked: true, parentId: "group0000001" },
    ]);
  });

  it("skips nodes a peer wrote with an unknown type", () => {
    const project = projectWith([frame("frame0000001")]);
    project.boards
      .at(BOARD)
      ?.record("nodes")
      ?.at(id("frame0000001"))
      ?.set("type", "bogus" as never, "system");
    expect(readLayers(project, BOARD)).toEqual([]);
  });
});

describe("indexLayers and flattenLayers", () => {
  const layers = [
    layer("a00000000001"),
    layer("b00000000002", "a00000000001"),
    layer("c00000000003"),
  ];

  it("orders topmost first and nests children under their parent", () => {
    const rows = flattenLayers(indexLayers(layers), new Set());
    expect(ids(rows)).toEqual(["c00000000003", "a00000000001", "b00000000002"]);
    expect(rows.map((row) => row.depth)).toEqual([0, 0, 1]);
    expect(rows[1]).toMatchObject({ hasChildren: true, expanded: true });
  });

  it("hides the children of a collapsed layer", () => {
    const rows = flattenLayers(indexLayers(layers), new Set(["a00000000001"]));
    expect(ids(rows)).toEqual(["c00000000003", "a00000000001"]);
    expect(rows[1]).toMatchObject({ hasChildren: true, expanded: false });
  });

  it("shows layers with a missing parent, and parent cycles, at the top level", () => {
    const odd = [
      layer("a00000000001", "gone00000000"),
      layer("b00000000002", "c00000000003"),
      layer("c00000000003", "b00000000002"),
    ];
    const rows = flattenLayers(indexLayers(odd), new Set());
    expect(ids(rows).sort()).toEqual(["a00000000001", "b00000000002", "c00000000003"]);
    expect(rows.every((row) => row.depth === 0)).toBe(true);
  });

  it("lists the ancestors of a layer, nearest first", () => {
    const index = indexLayers([
      layer("a00000000001"),
      layer("b00000000002", "a00000000001"),
      layer("c00000000003", "b00000000002"),
    ]);
    expect(ancestorsOf(index, "c00000000003")).toEqual(["b00000000002", "a00000000001"]);
  });
});

describe("rowWindow", () => {
  it("mounts everything for a small list", () => {
    expect(rowWindow(VIRTUALIZE_AFTER, 0, 100)).toEqual({ start: 0, end: VIRTUALIZE_AFTER });
  });

  it("mounts the rows in view plus an overscan for a long list", () => {
    const window = rowWindow(1000, 100 * ROW_HEIGHT, 10 * ROW_HEIGHT);
    expect(window.start).toBeLessThan(100);
    expect(window.end).toBeGreaterThan(110);
    expect(window.end - window.start).toBeLessThan(40);
  });

  it("stays inside the list at the ends", () => {
    expect(rowWindow(1000, 0, 280).start).toBe(0);
    expect(rowWindow(1000, 1e9, 280).end).toBe(1000);
  });
});

describe("dropPlace", () => {
  it("puts the layer in front in the upper half of the row", () => {
    expect(dropPlace(3, 28)).toBe("above");
    expect(dropPlace(20, 28)).toBe("below");
  });
});
