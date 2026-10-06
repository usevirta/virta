import { describe, expect, it } from "vitest";
import {
  boardToScreen,
  clientToScreen,
  screenToBoard,
  unionRects,
  visibleBoardRect,
  type Camera,
} from "./coords";

const CAMERAS: Camera[] = [
  { x: 0, y: 0, zoom: 1 },
  { x: 120, y: -80, zoom: 0.1 },
  { x: -340.5, y: 62.25, zoom: 0.37 },
  { x: 15, y: 900, zoom: 2.5 },
  { x: -1000, y: -1000, zoom: 4 },
];

describe("coords", () => {
  it("round-trips board and screen points at several zoom levels", () => {
    const points = [
      { x: 0, y: 0 },
      { x: 250, y: -75 },
      { x: -1234.5, y: 4321 },
    ];
    for (const camera of CAMERAS) {
      for (const point of points) {
        const back = screenToBoard(boardToScreen(point, camera), camera);
        expect(back.x).toBeCloseTo(point.x, 9);
        expect(back.y).toBeCloseTo(point.y, 9);
        const again = boardToScreen(screenToBoard(point, camera), camera);
        expect(again.x).toBeCloseTo(point.x, 9);
        expect(again.y).toBeCloseTo(point.y, 9);
      }
    }
  });

  it("applies scale first, then the translation", () => {
    expect(boardToScreen({ x: 10, y: 20 }, { x: 5, y: 7, zoom: 2 })).toEqual({ x: 25, y: 47 });
    expect(screenToBoard({ x: 25, y: 47 }, { x: 5, y: 7, zoom: 2 })).toEqual({ x: 10, y: 20 });
  });

  it("measures client points from the canvas corner", () => {
    expect(clientToScreen({ x: 300, y: 200 }, { left: 260, top: 56 })).toEqual({ x: 40, y: 144 });
  });

  it("computes the visible board rectangle", () => {
    expect(visibleBoardRect({ x: 100, y: 50, zoom: 0.5 }, { width: 400, height: 200 })).toEqual({
      x: -200,
      y: -100,
      w: 800,
      h: 400,
    });
  });

  it("unions rectangles", () => {
    expect(unionRects([])).toBeNull();
    expect(
      unionRects([
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 20, y: -5, w: 5, h: 5 },
      ]),
    ).toEqual({ x: 0, y: -5, w: 25, h: 15 });
  });
});
