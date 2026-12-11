import { NodeId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { BOARD_MODE, createFrameModeStore } from "./frame-mode";

const A = NodeId.parse("frame0000001");
const B = NodeId.parse("frame0000002");
const element = { vid: "a1b2c3d4", rect: { x: 0, y: 0, width: 10, height: 10 }, tag: "h1" };

describe("frame mode store", () => {
  it("starts in board mode and goes back to it on exit", () => {
    const store = createFrameModeStore();
    expect(store.getSnapshot()).toBe(BOARD_MODE);
    store.enter(A, "interact");
    expect(store.getSnapshot()).toMatchObject({ frameId: A, mode: "interact", pick: null });
    store.exit();
    expect(store.getSnapshot()).toBe(BOARD_MODE);
  });

  it("keeps the point to pick only in edit mode", () => {
    const store = createFrameModeStore();
    store.enter(A, "edit", { x: 4, y: 8 });
    expect(store.getSnapshot()).toMatchObject({ mode: "edit", pick: { x: 4, y: 8 } });
    store.enter(A, "interact", { x: 1, y: 1 });
    expect(store.getSnapshot().pick).toBeNull();
  });

  it("stores the selected element of the active frame in edit mode only", () => {
    const store = createFrameModeStore();
    store.enter(A, "interact");
    store.selectElement(A, element);
    expect(store.getSnapshot().element).toBeNull();
    store.enter(A, "edit", { x: 4, y: 8 });
    store.selectElement(B, element);
    expect(store.getSnapshot().element).toBeNull();
    store.selectElement(A, element);
    expect(store.getSnapshot()).toMatchObject({ element, pick: null });
  });

  it("drops the element when the mode or the frame changes", () => {
    const store = createFrameModeStore();
    store.enter(A, "edit");
    store.selectElement(A, element);
    store.enter(A, "edit");
    expect(store.getSnapshot().element).toBe(element);
    store.enter(A, "interact");
    expect(store.getSnapshot().element).toBeNull();
    store.enter(A, "edit");
    store.selectElement(A, element);
    store.enter(B, "edit");
    expect(store.getSnapshot()).toMatchObject({ frameId: B, element: null });
  });

  it("keeps the inspected state of the selected element only", () => {
    const store = createFrameModeStore();
    const inspected = { vid: "a1b2c3d4", info: null };
    store.enter(A, "edit");
    store.setInspected(A, inspected);
    expect(store.getSnapshot().inspected).toBeNull();
    store.selectElement(A, element);
    store.setInspected(B, inspected);
    store.setInspected(A, { vid: "ffffffff", info: null });
    expect(store.getSnapshot().inspected).toBeNull();
    store.setInspected(A, inspected);
    expect(store.getSnapshot().inspected).toBe(inspected);
    // Reselecting the same element keeps it; another element or leaving edit mode drops it.
    store.selectElement(A, { ...element });
    expect(store.getSnapshot().inspected).toBe(inspected);
    store.selectElement(A, { ...element, vid: "b2c3d4e5" });
    expect(store.getSnapshot().inspected).toBeNull();
    store.selectElement(A, element);
    store.setInspected(A, inspected);
    store.enter(A, "interact");
    expect(store.getSnapshot().inspected).toBeNull();
  });

  it("notifies only on changes", () => {
    const store = createFrameModeStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.exit();
    store.enter(A, "interact");
    store.enter(A, "interact");
    store.enter(A, "board");
    expect(calls).toBe(2);
    expect(store.getSnapshot()).toBe(BOARD_MODE);
  });
});
