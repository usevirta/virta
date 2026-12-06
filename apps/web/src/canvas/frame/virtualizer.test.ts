import { describe, expect, it } from "vitest";
import {
  HYSTERESIS_PX,
  LIVE_MIN_ZOOM,
  MAX_LIVE_FRAMES,
  paintedBounds,
  prioritizeFrames,
  visibleFrames,
  type FrameBox,
} from "./virtualizer";
import type { Rect } from "../coords";

/** Unrotated frames from board rects. */
const boxes = (entries: [string, Rect][]) =>
  new Map<string, FrameBox>(entries.map(([id, rect]) => [id, { ...rect, rotation: 0 }]));

const SIZE = { width: 1000, height: 800 };
const AT_ORIGIN = { x: 0, y: 0, zoom: 1 };
const NONE = new Set<string>();

/** `count` frames of 50×40 in a grid filling the 1000×800 screen at zoom 1. */
function grid(count: number, columns = 10): Map<string, FrameBox> {
  const frames = new Map<string, FrameBox>();
  for (let index = 0; index < count; index += 1) {
    const x = (index % columns) * 100 + 25;
    const y = Math.floor(index / columns) * 100 + 30;
    frames.set(`f${String(index).padStart(2, "0")}`, { x, y, w: 50, h: 40, rotation: 0 });
  }
  return frames;
}

/** Frame `id` centered `dx`, `dy` board units away from the screen center (500, 400). */
const around = (entries: [string, number, number][]) =>
  boxes(entries.map(([id, dx, dy]) => [id, { x: 500 + dx - 5, y: 400 + dy - 5, w: 10, h: 10 }]));

describe("prioritizeFrames", () => {
  it("keeps at most the limit of frames live, the closest to the center first", () => {
    const frames = grid(40);
    const live = prioritizeFrames(frames, AT_ORIGIN, SIZE, NONE);
    expect(MAX_LIVE_FRAMES).toBe(30);
    expect(live.size).toBe(30);
    const distance = (id: string) => {
      const r = frames.get(id)!;
      return Math.hypot(r.x + r.w / 2 - 500, r.y + r.h / 2 - 400);
    };
    const kept = Math.max(...[...live].map(distance));
    const dropped = [...frames.keys()].filter((id) => !live.has(id));
    expect(dropped).toHaveLength(10);
    for (const id of dropped) expect(distance(id)).toBeGreaterThanOrEqual(kept);
    expect(prioritizeFrames(frames, AT_ORIGIN, SIZE, NONE, 5).size).toBe(5);
    expect(prioritizeFrames(frames, AT_ORIGIN, SIZE, NONE, 0).size).toBe(0);
  });

  it("turns every frame into a thumbnail below 25% zoom", () => {
    const frames = grid(4);
    expect(LIVE_MIN_ZOOM).toBe(0.25);
    expect(prioritizeFrames(frames, { x: 0, y: 0, zoom: 0.25 }, SIZE, NONE).size).toBe(4);
    expect(prioritizeFrames(frames, { x: 0, y: 0, zoom: 0.24 }, SIZE, NONE).size).toBe(0);
    expect(
      prioritizeFrames(frames, { x: 0, y: 0, zoom: 0.24 }, SIZE, new Set(frames.keys())).size,
    ).toBe(0);
  });

  it("keeps only frames on screen live: frames off screen are unloaded", () => {
    const frames = boxes([
      ["edge", { x: 990, y: 0, w: 100, h: 100 }],
      ["center", { x: 450, y: 350, w: 100, h: 100 }],
      ["off screen", { x: 1040, y: 350, w: 100, h: 100 }],
      ["far", { x: 2100, y: 350, w: 100, h: 100 }],
    ]);
    expect([...prioritizeFrames(frames, AT_ORIGIN, SIZE, NONE)]).toEqual(["center", "edge"]);
    // Even a live frame goes once it is clearly off screen.
    expect([...prioritizeFrames(frames, AT_ORIGIN, SIZE, new Set(frames.keys()))]).toEqual([
      "center",
      "edge",
    ]);
  });

  it("uses the rotated bounds of a frame", () => {
    // Tall and thin left of the screen: rotated a quarter turn it reaches onto the screen.
    const upright = { x: -60, y: 300, w: 10, h: 200 };
    expect(prioritizeFrames(boxes([["f", upright]]), AT_ORIGIN, SIZE, NONE).size).toBe(0);
    const turned = new Map([["f", { ...upright, rotation: 90 }]]);
    expect([...prioritizeFrames(turned, AT_ORIGIN, SIZE, NONE)]).toEqual(["f"]);
    expect([...visibleFrames(turned, AT_ORIGIN, SIZE, NONE)]).toEqual(["f"]);
  });

  it("does not swap a live frame for one that is barely closer", () => {
    const frames = around([
      ["a", 200, 0],
      ["b", 190, 0],
    ]);
    expect([...prioritizeFrames(frames, AT_ORIGIN, SIZE, NONE, 1)]).toEqual(["b"]);
    // "a" is live: "b" must be more than HYSTERESIS_PX closer to replace it.
    expect([...prioritizeFrames(frames, AT_ORIGIN, SIZE, new Set(["a"]), 1)]).toEqual(["a"]);
    const clearlyCloser = around([
      ["a", 200, 0],
      ["b", 200 - HYSTERESIS_PX - 1, 0],
    ]);
    expect([...prioritizeFrames(clearlyCloser, AT_ORIGIN, SIZE, new Set(["a"]), 1)]).toEqual(["b"]);
  });

  it("counts the hysteresis in screen pixels at any zoom", () => {
    const frames = around([
      ["a", 100, 0],
      ["b", 90, 0],
    ]);
    // At 50% the 10 board units are 5 screen pixels: not enough to replace "a".
    const half = { x: 250, y: 200, zoom: 0.5 };
    expect([...prioritizeFrames(frames, half, SIZE, new Set(["a"]), 1)]).toEqual(["a"]);
    // At 400% they are 40 screen pixels.
    const zoomed = { x: -1500, y: -1200, zoom: 4 };
    expect([...prioritizeFrames(frames, zoomed, SIZE, new Set(["a"]), 1)]).toEqual(["b"]);
  });

  it("keeps a live frame on screen until it is clearly out", () => {
    const leaving = boxes([
      ["leaving", { x: -60, y: 100, w: 50, h: 50 }],
      ["gone", { x: -60 - HYSTERESIS_PX, y: 300, w: 50, h: 50 }],
    ]);
    // 10 px off screen: still on screen for a live frame, not for any other.
    const live = new Set(["leaving", "gone"]);
    expect([...prioritizeFrames(leaving, AT_ORIGIN, SIZE, live)]).toEqual(["leaving"]);
    expect([...prioritizeFrames(leaving, AT_ORIGIN, SIZE, NONE)]).toEqual([]);
  });

  it("treats every frame as on screen while the canvas size is unknown", () => {
    const frames = boxes([["far", { x: 1e5, y: 1e5, w: 10, h: 10 }]]);
    expect(prioritizeFrames(frames, AT_ORIGIN, { width: 0, height: 0 }, NONE).has("far")).toBe(
      true,
    );
  });
});

describe("painted bounds", () => {
  it("count what an unclipped frame paints, rotated around the center of its box", () => {
    // The card spans board y -300..-200 (above the screen); its overflow reaches down to 300.
    const card = { x: 400, y: -300, w: 100, h: 100, rotation: 0 };
    const painted = { ...card, h: 600, origin: { x: 450, y: -250 } };
    expect(prioritizeFrames(new Map([["f", card]]), AT_ORIGIN, SIZE, NONE).size).toBe(0);
    expect([...prioritizeFrames(new Map([["f", painted]]), AT_ORIGIN, SIZE, NONE)]).toEqual(["f"]);
    // Turned upside down around the card center the overflow points up, off screen; around its
    // own center it would still cover the screen.
    const turned = { ...painted, rotation: 180 };
    const bounds = paintedBounds(turned);
    expect(bounds.x).toBeCloseTo(400);
    expect(bounds.y).toBeCloseTo(-800);
    expect(bounds.w).toBeCloseTo(100);
    expect(bounds.h).toBeCloseTo(600);
    expect(prioritizeFrames(new Map([["f", turned]]), AT_ORIGIN, SIZE, NONE).size).toBe(0);
  });
});

describe("visibleFrames", () => {
  it("lists the frames on screen at any zoom, with the same exit margin", () => {
    const frames = boxes([
      ["on", { x: 100, y: 100, w: 10, h: 10 }],
      ["leaving", { x: -20, y: 100, w: 10, h: 10 }],
      ["off", { x: 2000, y: 100, w: 10, h: 10 }],
    ]);
    expect([...visibleFrames(frames, AT_ORIGIN, SIZE, NONE)]).toEqual(["on"]);
    expect([...visibleFrames(frames, AT_ORIGIN, SIZE, new Set(["leaving"]))]).toEqual([
      "on",
      "leaving",
    ]);
    // Below the live zoom threshold frames are still visible (as thumbnails).
    const far = { x: 0, y: 0, zoom: 0.1 };
    expect([...visibleFrames(frames, far, SIZE, NONE)]).toEqual(["on", "off"]);
    expect([...visibleFrames(frames, AT_ORIGIN, { width: 0, height: 0 }, NONE)]).toHaveLength(3);
  });
});
