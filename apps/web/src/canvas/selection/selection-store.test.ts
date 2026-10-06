import { NodeId } from "@virta/schema";
import { describe, expect, it, vi } from "vitest";
import { createSelectionStore } from "./selection-store";

const a = NodeId.parse("node00000001");
const b = NodeId.parse("node00000002");

describe("selection store", () => {
  it("sets, toggles, adds and clears, notifying only on change", () => {
    const store = createSelectionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set([a]);
    expect(store.getSnapshot()).toEqual([a]);
    store.set([a]);
    expect(listener).toHaveBeenCalledTimes(1);
    store.toggle(b);
    expect(store.getSnapshot()).toEqual([a, b]);
    store.toggle(a);
    expect(store.getSnapshot()).toEqual([b]);
    store.add([b, a]);
    expect(store.getSnapshot()).toEqual([b, a]);
    expect(store.has(a)).toBe(true);
    store.clear();
    expect(store.getSnapshot()).toEqual([]);
    store.clear();
    expect(listener).toHaveBeenCalledTimes(5);
  });

  it("keeps the snapshot identity while nothing changes and stops notifying after unsubscribe", () => {
    const store = createSelectionStore([a]);
    const before = store.getSnapshot();
    store.set([a]);
    expect(store.getSnapshot()).toBe(before);
    const listener = vi.fn();
    const off = store.subscribe(listener);
    off();
    store.clear();
    expect(listener).not.toHaveBeenCalled();
  });
});
