import { describe, expect, it } from "vitest";
import { FRAME_DRAG_THRESHOLD, frameToolRect } from "./frame-tool";

const settings = {
  breakpoints: [{ id: "desktop", name: "Desktop", width: 1440, height: 1000 }],
  defaultBreakpointId: "desktop",
};

describe("frameToolRect", () => {
  it("spans the two corners in any drag direction", () => {
    const rect = (end: { x: number; y: number }) =>
      frameToolRect({ start: { x: 100, y: 100 }, end, zoom: 1, settings });
    expect(rect({ x: 300, y: 250 })).toEqual({ x: 100, y: 100, w: 200, h: 150 });
    expect(rect({ x: 40, y: 20 })).toEqual({ x: 40, y: 20, w: 60, h: 80 });
  });

  it("keeps a square with Shift, growing away from the start corner", () => {
    const rect = frameToolRect({
      start: { x: 100, y: 100 },
      end: { x: 60, y: 300 },
      zoom: 1,
      settings,
      square: true,
    });
    expect(rect).toEqual({ x: -100, y: 100, w: 200, h: 200 });
  });

  it("makes a default-breakpoint frame from a click, measured in screen pixels", () => {
    const click = { start: { x: 10, y: 20 }, end: { x: 10 + FRAME_DRAG_THRESHOLD - 1, y: 20 } };
    expect(frameToolRect({ ...click, zoom: 1, settings })).toEqual({
      x: 10,
      y: 20,
      w: 1440,
      h: 1000,
    });
    // Zoomed out, the same board distance is a smaller screen distance: still a click.
    expect(
      frameToolRect({
        start: { x: 0, y: 0 },
        end: { x: FRAME_DRAG_THRESHOLD * 2, y: 0 },
        zoom: 0.25,
        settings,
      }),
    ).toMatchObject({ w: 1440 });
  });
});
