import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { planRestore } from "./restore-update";

describe("restore operations", () => {
  it("restores text to two replicas on top of deletions, and becomes a no-op on retry", () => {
    const old = new Y.Doc();
    old.getText("html").insert(0, "Hello world");
    const live = new Y.Doc();
    Y.applyUpdate(live, Y.encodeStateAsUpdate(old));
    live.getText("html").delete(0, 5);
    live.getText("html").insert(0, "Goodbye");
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(live));
    const delta = planRestore(live, old, false);
    expect(delta).not.toBeNull();
    expect(live.getText("html").toJSON()).toBe("Goodbye world");
    for (const doc of [live, peer]) {
      Y.applyUpdate(doc, delta!);
      expect(doc.getText("html").toJSON()).toBe("Hello world");
      expect(planRestore(doc, old, false)).toBeNull();
    }
  });
  it("preserves non-BMP characters sharing a surrogate at the edit boundary", () => {
    const old = new Y.Doc(),
      live = new Y.Doc();
    old.getText("html").insert(0, "Hello 🌍");
    live.getText("html").insert(0, "Hello 🌏");
    Y.applyUpdate(live, planRestore(live, old, false)!);
    expect(live.getText("html").toJSON()).toBe("Hello 🌍");
  });
  it("keeps nested shared maps while restoring array members and removing later fields", () => {
    const old = new Y.Doc(),
      map = new Y.Map(),
      array = new Y.Array();
    old.getMap("boards").set("board", map);
    map.set("nodes", array);
    array.push(["original"]);
    const live = new Y.Doc();
    Y.applyUpdate(live, Y.encodeStateAsUpdate(old));
    const nested = live.getMap<Y.Map<unknown>>("boards").get("board")!;
    nested.set("extra", 1);
    (nested.get("nodes") as Y.Array<string>).push(["new"]);
    Y.applyUpdate(live, planRestore(live, old, true)!);
    expect(live.getMap("boards").get("board")).toBe(nested);
    expect(nested.toJSON()).toEqual({ nodes: ["original"] });
  });
});
