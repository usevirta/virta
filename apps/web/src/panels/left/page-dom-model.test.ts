import { NodeId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import {
  domAncestors,
  domIcon,
  flattenDom,
  readDomTree,
  sameDomTree,
  withPageDom,
} from "./page-dom-model";
import type { LayerRow } from "./layers-model";

const HTML =
  '<main data-vid="mc8r3t2n"><div class="virta-cd4r8s2x cards" data-vid="cd4r8s2x">' +
  '<p data-vid="pa1b2c3d">  One\n two </p><span>no vid</span></div></main>' +
  '<v-button data-vid="vb1b2c3d">Buy</v-button>';

describe("page element tree", () => {
  it("reads the elements with a vid, labelled by tag, own class and leaf text", () => {
    const tree = readDomTree(HTML)!;
    expect(tree.roots).toEqual(["mc8r3t2n", "vb1b2c3d"]);
    expect(tree.elements.get("cd4r8s2x")).toMatchObject({
      label: "div.cards",
      parent: "mc8r3t2n",
      children: ["pa1b2c3d"],
    });
    expect(tree.elements.get("pa1b2c3d")?.label).toBe("p “One two”");
    expect(domAncestors(tree, "pa1b2c3d")).toEqual(["cd4r8s2x", "mc8r3t2n"]);
    expect(sameDomTree(tree, readDomTree(HTML))).toBe(true);
    expect(sameDomTree(tree, readDomTree(HTML.replace("One", "Uno")))).toBe(false);
    expect(readDomTree('<p data-vid="a1b2c3d4">x</p><p data-vid="a1b2c3d4">')).not.toBeNull();
  });

  it("flattens the open elements, the top level open by default", () => {
    const tree = readDomTree(HTML)!;
    const rows = flattenDom(tree, "frame0000001", 1, (_, level) => level < 1);
    expect(rows.map((row) => [row.vid, row.depth, row.expanded])).toEqual([
      ["mc8r3t2n", 1, true],
      ["cd4r8s2x", 2, false],
      ["vb1b2c3d", 1, false],
    ]);
    expect(rows[0]?.id).toBe("frame0000001:mc8r3t2n");
  });

  it("puts the element rows under the frame row, which opens", () => {
    const tree = readDomTree(HTML)!;
    const layer = (id: string, depth: number): LayerRow => ({
      layer: { id: NodeId.parse(id), type: "frame", locked: false },
      depth,
      hasChildren: false,
      expanded: false,
    });
    const rows = [layer("section00001", 0), layer("frame0000001", 1), layer("frame0000002", 1)];
    const open = new Map([["frame0000001:cd4r8s2x", true]]);
    const merged = withPageDom(rows, "frame0000001", tree, new Set(), open);
    expect(merged.map((row) => ("kind" in row ? row.vid : row.layer.id))).toEqual([
      "section00001",
      "frame0000001",
      "mc8r3t2n",
      "cd4r8s2x",
      "pa1b2c3d",
      "vb1b2c3d",
      "frame0000002",
    ]);
    expect(merged[1]).toMatchObject({ hasChildren: true, expanded: true });
    const closed = withPageDom(rows, "frame0000001", tree, new Set(["frame0000001"]), open);
    expect(closed).toHaveLength(3);
    expect(withPageDom(rows, null, tree, new Set(), open)).toEqual(rows);
  });

  it("picks an icon by kind of element", () => {
    expect(domIcon("v-button")).toBe("instance");
    expect(domIcon("h2")).toBe("text");
    expect(domIcon("input")).toBe("rect");
    expect(domIcon("section")).toBe("layoutBlock");
  });
});
