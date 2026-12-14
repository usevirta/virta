import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCameraStore } from "../../canvas/camera";
import { DEFAULT_CAMERA, readProjectView, rememberView } from "./project-view";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", new EventTarget());
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("debounces camera movement and flushes once on page hide", () => {
  const camera = createCameraStore(DEFAULT_CAMERA);
  const write = vi.spyOn(localStorage, "setItem");
  const stop = rememberView("demo", "first", camera, () => true);
  camera.setViewport({ width: 800, height: 600 });
  camera.panBy(20, 10);
  vi.advanceTimersByTime(250);
  camera.panBy(10, -5);
  vi.advanceTimersByTime(250);
  expect(write).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(50);
  expect(readProjectView("demo")?.cameras.first).toEqual({ x: 126, y: 101, zoom: 1 });
  camera.zoomAt(2, { x: 0, y: 0 });
  window.dispatchEvent(new Event("pagehide"));
  expect(readProjectView("demo")?.cameras.first).toEqual(camera.getSnapshot());
  stop();
  vi.runAllTimers();
  expect(write).toHaveBeenCalledTimes(3);
});

it("flushes the outgoing board before a peer's camera takes over and keeps projects separate", () => {
  const camera = createCameraStore(DEFAULT_CAMERA);
  let board = "first";
  const stop = rememberView("demo", board, camera, () => board === "first");
  camera.panBy(50, 20);
  const first = camera.getSnapshot();
  board = "second";
  camera.setCamera({ x: 30, y: 20, zoom: 2 });
  stop();
  const leave = rememberView("demo", board, camera, () => true);
  camera.panBy(-20, 10);
  leave();
  expect(readProjectView("demo")).toEqual({
    boardId: "second",
    cameras: { first, second: camera.getSnapshot() },
  });
  expect(readProjectView("other")).toBeNull();
});

it("ignores damaged records and invalid cameras without throwing when storage is blocked", () => {
  localStorage.setItem("virta.view.demo", "{");
  expect(readProjectView("demo")).toBeNull();
  localStorage.setItem(
    "virta.view.demo",
    JSON.stringify({
      boardId: "first",
      cameras: { first: DEFAULT_CAMERA, second: { x: 0, y: 1, zoom: 0 } },
    }),
  );
  expect(readProjectView("demo")?.cameras.first).toEqual(DEFAULT_CAMERA);
  expect(readProjectView("demo")?.cameras.second).toBeUndefined();
  vi.stubGlobal("localStorage", {
    getItem: () => {
      throw new Error("Blocked");
    },
    setItem: () => {
      throw new Error("Blocked");
    },
  });
  expect(readProjectView("demo")).toBeNull();
  const stop = rememberView("demo", "first", createCameraStore(), () => true);
  stop();
});
