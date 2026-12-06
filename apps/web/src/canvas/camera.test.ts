import { describe, expect, it, vi } from "vitest";
import {
  clampZoom,
  createCameraStore,
  fitCamera,
  MAX_ZOOM,
  MIN_ZOOM,
  wheelIntent,
  zoomAtCamera,
} from "./camera";
import { boardToScreen, screenToBoard, type Camera } from "./coords";

describe("zoom clamp", () => {
  it("stays within [0.1, 4]", () => {
    expect(MIN_ZOOM).toBe(0.1);
    expect(MAX_ZOOM).toBe(4);
    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(50)).toBe(4);
    expect(clampZoom(1.5)).toBe(1.5);
    const camera: Camera = { x: 0, y: 0, zoom: 1 };
    expect(zoomAtCamera(camera, 100, { x: 0, y: 0 }).zoom).toBe(4);
    expect(zoomAtCamera(camera, 0, { x: 0, y: 0 }).zoom).toBe(0.1);
  });

  it("clamps the store, from the constructor and from every operation", () => {
    const store = createCameraStore({ x: 0, y: 0, zoom: 99 });
    expect(store.getSnapshot().zoom).toBe(4);
    store.zoomAt(0.0001, { x: 10, y: 10 });
    expect(store.getSnapshot().zoom).toBe(0.1);
    store.setCamera({ x: 0, y: 0, zoom: 12 });
    expect(store.getSnapshot().zoom).toBe(4);
  });
});

describe("zoom anchor", () => {
  it("keeps the board point under the cursor fixed", () => {
    const camera: Camera = { x: 80, y: -30, zoom: 0.8 };
    const anchor = { x: 412, y: 267 };
    const before = screenToBoard(anchor, camera);
    for (const zoom of [0.1, 0.5, 1, 2.2, 4, 10]) {
      const next = zoomAtCamera(camera, zoom, anchor);
      const after = screenToBoard(anchor, next);
      expect(after.x).toBeCloseTo(before.x, 9);
      expect(after.y).toBeCloseTo(before.y, 9);
      expect(boardToScreen(before, next).x).toBeCloseTo(anchor.x, 9);
    }
  });

  it("keeps it fixed through the store wheel path, including at the clamp", () => {
    const store = createCameraStore({ x: 10, y: 20, zoom: 1 });
    const anchor = { x: 300, y: 150 };
    const before = screenToBoard(anchor, store.getSnapshot());
    for (const factor of [1.15, 1.15, 0.9, 1.15, 1.15, 1.15, 1.15, 1.15, 1.15, 1.15, 1.15]) {
      store.zoomAt(factor, anchor);
      const after = screenToBoard(anchor, store.getSnapshot());
      expect(after.x).toBeCloseTo(before.x, 6);
      expect(after.y).toBeCloseTo(before.y, 6);
    }
  });
});

describe("fit", () => {
  const size = { width: 1000, height: 600 };

  it("centers the bounds and caps the zoom at 100%", () => {
    const camera = fitCamera({ x: 0, y: 0, w: 100, h: 50 }, size);
    expect(camera.zoom).toBe(1);
    const center = boardToScreen({ x: 50, y: 25 }, camera);
    expect(center.x).toBeCloseTo(500);
    expect(center.y).toBeCloseTo(300);
  });

  it("shrinks large bounds to fit with padding", () => {
    const camera = fitCamera({ x: -500, y: -500, w: 4000, h: 1000 }, size, { padding: 50 });
    expect(camera.zoom).toBeCloseTo(900 / 4000);
    const left = boardToScreen({ x: -500, y: 0 }, camera);
    expect(left.x).toBeCloseTo(50);
  });

  it("centers in the area left by the insets", () => {
    const camera = fitCamera({ x: 0, y: 0, w: 100, h: 100 }, size, {
      insets: { top: 60, right: 0, bottom: 70, left: 0 },
    });
    expect(boardToScreen({ x: 50, y: 50 }, camera).y).toBeCloseTo(60 + (600 - 130) / 2);
  });
});

describe("wheel", () => {
  const base = {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
  };

  it("zooms with ctrl or cmd, pans otherwise", () => {
    const pinch = wheelIntent({ ...base, ctrlKey: true, deltaY: -5 });
    expect(pinch.kind).toBe("zoom");
    expect(pinch.kind === "zoom" && pinch.factor).toBeGreaterThan(1);
    const cmd = wheelIntent({ ...base, metaKey: true, deltaY: 100 });
    expect(cmd.kind === "zoom" && cmd.factor).toBeLessThan(1);
    expect(wheelIntent({ ...base, deltaX: 4, deltaY: 30 })).toEqual({
      kind: "pan",
      dx: -4,
      dy: -30,
    });
  });

  it("turns shift+wheel into a horizontal pan and clamps one event's zoom", () => {
    expect(wheelIntent({ ...base, shiftKey: true, deltaY: 40 })).toEqual({
      kind: "pan",
      dx: -40,
      dy: 0,
    });
    const huge = wheelIntent({ ...base, ctrlKey: true, deltaY: -10_000 });
    expect(huge.kind === "zoom" && huge.factor).toBeCloseTo(1.15);
  });
});

describe("store", () => {
  it("notifies subscribers only when the camera changes and replaces the snapshot", () => {
    const store = createCameraStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    const first = store.getSnapshot();
    store.panBy(0, 0);
    expect(listener).not.toHaveBeenCalled();
    store.panBy(5, -3);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).not.toBe(first);
    expect(store.getSnapshot()).toEqual({ x: 5, y: -3, zoom: 1 });
    off();
    store.panBy(1, 1);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("notifies listeners when the canvas is resized, keeping the same snapshot", () => {
    const store = createCameraStore();
    const listener = vi.fn();
    store.subscribe(listener);
    const snapshot = store.getSnapshot();
    store.setViewport({ width: 800, height: 600 });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot()).toBe(snapshot);
    // Same size (insets only): nothing visible changed.
    store.setViewport({ width: 800, height: 600 }, { top: 10, right: 0, bottom: 0, left: 0 });
    expect(listener).toHaveBeenCalledTimes(1);
    store.setViewport({ width: 800, height: 500 });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("zooms to 100% around the viewport center and fits the content", () => {
    const store = createCameraStore({ x: 0, y: 0, zoom: 0.5 });
    store.setViewport({ width: 800, height: 600 });
    const center = { x: 400, y: 300 };
    const board = screenToBoard(center, store.getSnapshot());
    store.zoomTo100();
    expect(store.getSnapshot().zoom).toBe(1);
    expect(boardToScreen(board, store.getSnapshot()).x).toBeCloseTo(400);

    store.setBounds({ content: () => ({ x: 0, y: 0, w: 3000, h: 3000 }) });
    store.zoomToFit();
    expect(store.getSnapshot().zoom).toBeLessThan(1);
    store.setBounds({
      content: () => ({ x: 0, y: 0, w: 3000, h: 3000 }),
      selection: () => ({ x: 100, y: 100, w: 100, h: 100 }),
    });
    store.zoomToSelection();
    const selected = boardToScreen({ x: 150, y: 150 }, store.getSnapshot());
    expect(selected.x).toBeCloseTo(400);
    expect(selected.y).toBeCloseTo(300);
  });

  it("falls back to the content when nothing is selected", () => {
    const store = createCameraStore();
    store.setViewport({ width: 800, height: 600 });
    store.setBounds({ content: () => ({ x: 0, y: 0, w: 400, h: 300 }), selection: () => null });
    store.zoomToSelection();
    expect(boardToScreen({ x: 200, y: 150 }, store.getSnapshot())).toEqual({ x: 400, y: 300 });
  });
});
