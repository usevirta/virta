import { describe, expect, it } from "vitest";
import { splitLayers } from "./layers";

type Entry = { id: string; type: string };

const entry = (id: string, type: string): Entry => ({ id, type });
const inSvg = (e: Entry) => e.type !== "frame";
const shape = (groups: ReturnType<typeof splitLayers<Entry>>) =>
  groups.map((group) =>
    group.kind === "svg" ? group.entries.map((e) => e.id) : `frame:${group.entry.id}`,
  );

describe("splitLayers", () => {
  it("keeps the z-order with frames between the whiteboard runs", () => {
    const groups = splitLayers(
      [
        entry("s1", "sticky"),
        entry("t1", "text"),
        entry("f1", "frame"),
        entry("s2", "sticky"),
        entry("f2", "frame"),
        entry("f3", "frame"),
        entry("r1", "shape"),
        entry("s3", "sticky"),
      ],
      inSvg,
    );
    expect(shape(groups)).toEqual([
      ["s1", "t1"],
      "frame:f1",
      ["s2"],
      "frame:f2",
      "frame:f3",
      ["r1", "s3"],
    ]);
  });

  it("gives every group a distinct key", () => {
    const groups = splitLayers(
      [entry("a", "sticky"), entry("f", "frame"), entry("b", "sticky")],
      inSvg,
    );
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });

  it("puts a board without frames in one SVG and one without whiteboard nodes in none", () => {
    expect(shape(splitLayers([entry("a", "sticky"), entry("b", "shape")], inSvg))).toEqual([
      ["a", "b"],
    ]);
    expect(shape(splitLayers([entry("f", "frame")], inSvg))).toEqual(["frame:f"]);
    expect(splitLayers([], inSvg)).toEqual([]);
  });
});
