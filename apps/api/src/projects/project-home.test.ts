import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { coverFrameId, frameIds } from "./project-home";
import { StarBody } from "./projects.controller";

describe("project home", () => {
  it("takes an explicit star state and never accepts a caller identity", () => {
    expect(StarBody.parse({ starred: false })).toEqual({ starred: false });
    expect(StarBody.safeParse({ starred: "false" }).success).toBe(false);
    expect(StarBody.safeParse({ starred: true, userId: "other" }).success).toBe(false);
  });
  it("prefers an available cover and requests a first frame on a cold miss", () => {
    const covers = new Set(["other/a", "root/b"]);
    expect(coverFrameId(["a", "b"], "root", covers)).toBe("b");
    expect(coverFrameId(["a", "c"], "root", covers)).toBe("a");
    expect(coverFrameId([], "root", covers)).toBeNull();
  });
  it("counts frames across boards after replaying updates", () => {
    const doc = new Y.Doc();
    const boards = doc.getMap("boards");
    const add = (id: string, type: string) => {
      const board = new Y.Map();
      boards.set(id, board);
      const nodes = new Y.Map();
      board.set("nodes", nodes);
      nodes.set(id, new Y.Map([["type", type]]));
    };
    add("a", "frame");
    add("b", "section");
    const checkpoint = Y.encodeStateAsUpdate(doc);
    const before = Y.encodeStateVector(doc);
    add("c", "frame");
    expect(frameIds({ checkpoint, updates: [Y.encodeStateAsUpdate(doc, before)] }).sort()).toEqual([
      "a",
      "c",
    ]);
    doc.destroy();
  });
});
