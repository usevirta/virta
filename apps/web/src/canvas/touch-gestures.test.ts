import { describe, expect, it, vi } from "vitest";
import { createCameraStore } from "./camera";
import { boardToScreen, screenToBoard } from "./coords";
import { createTouchGestures } from "./touch-gestures";

function setup() {
  const camera = createCameraStore({ x: 10, y: -20, zoom: 0.5 });
  const onTap = vi.fn();
  return { camera, onTap, gestures: createTouchGestures(camera, onTap) };
}

describe("board gestures", () => {
  it("pans by screen pixels and ignores untracked pointers", () => {
    const { camera, gestures, onTap } = setup();
    gestures.down(1, { x: 10, y: 30 }, 0);
    gestures.move(2, { x: 40, y: 50 });
    gestures.move(1, { x: 60, y: 10 });
    gestures.up(1, { x: 60, y: 10 }, 100);
    gestures.move(1, { x: 80, y: 30 });
    expect(camera.getSnapshot()).toEqual({ x: 60, y: -40, zoom: 0.5 });
    expect(onTap).not.toHaveBeenCalled();
  });

  it("scales by the distance ratio and keeps the board point under the moving midpoint", () => {
    const { camera, gestures, onTap } = setup();
    const anchor = screenToBoard({ x: 100, y: 100 }, camera.getSnapshot());
    gestures.down(1, { x: 50, y: 100 }, 0);
    gestures.down(2, { x: 150, y: 100 }, 10);
    gestures.move(2, { x: 250, y: 100 });
    gestures.move(1, { x: 10, y: 100 });
    expect(camera.getSnapshot().zoom).toBeCloseTo(1.2);
    expect(boardToScreen(anchor, camera.getSnapshot())).toEqual({ x: 130, y: 100 });

    gestures.up(2, { x: 250, y: 100 }, 100);
    gestures.move(1, { x: 10, y: 120 });
    gestures.up(1, { x: 10, y: 120 }, 120);
    expect(boardToScreen(anchor, camera.getSnapshot())).toEqual({ x: 130, y: 120 });
    expect(onTap).not.toHaveBeenCalled();
  });

  it("accepts only single-pointer taps under 8 pixels and 500 milliseconds", () => {
    const { gestures, onTap } = setup();
    const start = { x: 30, y: 20 };
    gestures.down(1, start, 100);
    gestures.up(1, start, 600);
    gestures.down(1, start, 700);
    gestures.up(1, { x: 38, y: 20 }, 800);
    gestures.down(1, start, 900);
    gestures.move(1, { x: 36, y: 26 });
    gestures.move(1, start);
    gestures.up(1, start, 1000);
    gestures.down(1, start, 1100);
    gestures.up(1, { x: 37, y: 20 }, 1599);
    expect(onTap).toHaveBeenCalledExactlyOnceWith({ x: 37, y: 20 });
  });

  it("never taps after cancellation or a second contact, even without motion", () => {
    const { gestures, onTap } = setup();
    const point = { x: 20, y: 30 };
    gestures.down(1, point, 0);
    gestures.cancel(1);
    gestures.up(1, point, 30);
    gestures.down(2, point, 40);
    gestures.down(3, point, 50);
    gestures.cancel(3);
    gestures.up(2, point, 60);
    expect(onTap).not.toHaveBeenCalled();
  });

  it("keeps a finite camera when two contacts coincide", () => {
    const { camera, gestures } = setup();
    const point = { x: 20, y: 30 };
    gestures.down(1, point, 0);
    gestures.down(2, point, 10);
    gestures.move(1, { x: 20, y: 50 });
    gestures.move(2, { x: 20, y: 50 });
    expect(camera.getSnapshot()).toEqual({ x: 10, y: 0, zoom: 0.5 });
  });
});
