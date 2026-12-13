import { NodeId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { createTextEditStore, type TextEditLock } from "./text-edit";

const STICKY = NodeId.parse("sticky000001");
const lock = (): TextEditLock => ({ begin: () => true, end: () => undefined });

describe("text edit store", () => {
  it("opens a node that mounts after the request", () => {
    const store = createTextEditStore();
    store.open(STICKY);
    expect(store.getSnapshot()).toBeNull();
    store.register(STICKY, lock());
    expect(store.getSnapshot()).toBe(STICKY);
  });

  it("keeps the editor open when the renderer remounts right after opening", () => {
    const store = createTextEditStore();
    store.open(STICKY);
    const unregister = store.register(STICKY, lock());
    expect(store.getSnapshot()).toBe(STICKY);
    // The node is re-keyed after the document insert: unmount, then mount again.
    unregister();
    store.register(STICKY, lock());
    expect(store.getSnapshot()).toBe(STICKY);
  });

  it("drops the request when the node never comes back", async () => {
    const store = createTextEditStore();
    store.open(STICKY);
    store.register(STICKY, lock())();
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.register(STICKY, lock());
    expect(store.getSnapshot()).toBeNull();
  });
});
