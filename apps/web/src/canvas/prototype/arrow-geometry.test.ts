import { describe, expect, it } from "vitest";
import {
  elementRectOnBoard,
  flowArrow,
  frameAnchor,
  layoutArrows,
  nearestEdge,
  type FrameBox,
} from "./arrow-geometry";

const FRAME: FrameBox = { x: 100, y: 200, w: 400, h: 300, rotation: 0 };
const ELEMENT = { x: 20, y: 40, width: 100, height: 30 };
const CAMERA = { x: 0, y: 0, zoom: 1 };

describe("elementRectOnBoard", () => {
  it("offsets the element's frame document rect by the frame position", () => {
    expect(elementRectOnBoard(FRAME, ELEMENT)).toEqual({ x: 120, y: 240, w: 100, h: 30 });
  });

  it("turns the element around the frame center with the frame", () => {
    const turned = elementRectOnBoard({ ...FRAME, rotation: 180 }, ELEMENT);
    // The element center (170, 255) mirrors through the frame center (300, 350) to (430, 445).
    expect(turned.x).toBeCloseTo(380);
    expect(turned.y).toBeCloseTo(430);
    expect(turned.w).toBe(100);
  });
});

describe("nearestEdge", () => {
  const target = { x: 1000, y: 0, w: 400, h: 300 };
  it("lands on a side edge when the destination is beside the source", () => {
    expect(nearestEdge({ x: 0, y: 100, w: 50, h: 20 }, target)).toBe("left");
    expect(nearestEdge({ x: 1600, y: 100, w: 50, h: 20 }, target)).toBe("right");
  });

  it("lands on the top or bottom edge when the destination is above or below", () => {
    expect(nearestEdge({ x: 1100, y: -500, w: 50, h: 20 }, target)).toBe("top");
    expect(nearestEdge({ x: 1100, y: 900, w: 50, h: 20 }, target)).toBe("bottom");
  });

  it("picks the axis with the larger gap for a diagonal destination", () => {
    expect(nearestEdge({ x: 800, y: -900, w: 50, h: 20 }, target)).toBe("top");
    expect(nearestEdge({ x: 0, y: -100, w: 50, h: 20 }, target)).toBe("left");
  });
});

describe("flowArrow", () => {
  it("leaves the element's facing side and lands on the nearest point of the edge", () => {
    const arrow = flowArrow({ x: 0, y: 100, w: 50, h: 20 }, { x: 400, y: 0, w: 300, h: 600 });
    expect(arrow.edge).toBe("left");
    expect(arrow.start).toEqual({ x: 50, y: 110 });
    expect(arrow.end).toEqual({ x: 400, y: 110 });
    expect(arrow.path.startsWith("M50 110 C")).toBe(true);
    expect(arrow.head).toBe("M391 104.5 L400 110 L391 115.5");
  });

  it("keeps the landing point away from the corners of the edge", () => {
    const arrow = flowArrow({ x: 0, y: -100, w: 50, h: 20 }, { x: 400, y: 0, w: 300, h: 600 });
    expect(arrow.edge).toBe("left");
    expect(arrow.end).toEqual({ x: 400, y: 24 });
  });

  it("lands on the top edge from above, with the head pointing down", () => {
    const arrow = flowArrow({ x: 100, y: 0, w: 40, h: 20 }, { x: 0, y: 500, w: 400, h: 300 });
    expect(arrow.edge).toBe("top");
    expect(arrow.start).toEqual({ x: 120, y: 20 });
    expect(arrow.end).toEqual({ x: 120, y: 500 });
    expect(arrow.head).toBe("M114.5 491 L120 500 L125.5 491");
  });
});

describe("layoutArrows", () => {
  const frames = new Map<string, FrameBox>([
    ["a", FRAME],
    ["b", { x: 800, y: 200, w: 400, h: 300, rotation: 0 }],
  ]);
  const flow = (id: string, from: string, vid: string, to: object) => ({
    id,
    from: { frameId: from, vid },
    to,
  });

  it("starts at the element's last known rect, in screen coordinates", () => {
    const [layout] = layoutArrows(
      [flow("f1", "a", "a1b2c3d4", { frameId: "b" })],
      frames,
      () => ({ a1b2c3d4: [ELEMENT] }),
      { x: 10, y: 20, zoom: 0.5 },
    );
    expect(layout?.hot).toEqual({ x: 70, y: 140, w: 50, h: 15 });
    expect(layout?.arrow.start).toEqual({ x: 120, y: 147.5 });
    expect(layout?.arrow.end.x).toBe(410);
    expect(layout?.broken).toBe(false);
  });

  it("starts at the side of the source frame while its rects are not known", () => {
    const [layout] = layoutArrows(
      [flow("f1", "a", "a1b2c3d4", { frameId: "b" })],
      frames,
      () => undefined,
      CAMERA,
    );
    expect(layout?.hot).toBeNull();
    expect(layout?.broken).toBe(false);
    const anchor = frameAnchor(FRAME, frames.get("b") ?? FRAME);
    expect(layout?.arrow.start).toEqual({ x: anchor.x, y: anchor.y });
  });

  it("marks arrows whose element the frame no longer has", () => {
    const [layout] = layoutArrows(
      [flow("f1", "a", "a1b2c3d4", { frameId: "b" })],
      frames,
      () => ({ other123: [ELEMENT] }),
      CAMERA,
    );
    expect(layout?.broken).toBe(true);
  });

  it("draws nothing for missing frames and special actions", () => {
    expect(
      layoutArrows(
        [
          flow("f1", "a", "a1b2c3d4", { frameId: "gone" }),
          flow("f2", "gone", "a1b2c3d4", { frameId: "b" }),
          flow("f3", "a", "a1b2c3d4", { action: "back" }),
        ],
        frames,
        () => undefined,
        CAMERA,
      ),
    ).toEqual([]);
  });
});
