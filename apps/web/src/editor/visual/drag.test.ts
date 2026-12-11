import { describe, expect, it } from "vitest";
import {
  dropSiblings,
  dropTarget,
  flowOf,
  movedOffset,
  movedPosition,
  renderedFlow,
  type DropSibling,
} from "./drag";

const box = (index: number, x: number, y: number, width = 100, height = 40): DropSibling => ({
  index,
  rect: { x, y, width, height },
});

describe("drop index", () => {
  it("reads the flow from the parent's layout", () => {
    expect(flowOf({ display: "flex", flexDirection: "row" })).toEqual({
      axis: "row",
      reverse: false,
    });
    expect(flowOf({ display: "inline-flex", flexDirection: "column-reverse" })).toEqual({
      axis: "column",
      reverse: true,
    });
    expect(flowOf({ display: "grid", flexDirection: "row" })).toEqual({
      axis: "row",
      reverse: false,
    });
    expect(flowOf({ display: "block", flexDirection: "row" })).toEqual({
      axis: "column",
      reverse: false,
    });
    expect(flowOf(null).axis).toBe("column");
  });

  it("lands in a row before the first sibling whose middle the point has not passed", () => {
    const row = [box(0, 0, 0), box(1, 110, 0), box(2, 220, 0)];
    const flow = flowOf({ display: "flex", flexDirection: "row" });
    expect(dropTarget(row, { x: 20, y: 20 }, flow)).toEqual({
      index: 0,
      line: { x: 0, y: 0, width: 0, height: 40 },
    });
    expect(dropTarget(row, { x: 170, y: 90 }, flow)?.index).toBe(2);
    expect(dropTarget(row, { x: 400, y: -30 }, flow)).toEqual({
      index: 3,
      line: { x: 320, y: 0, width: 0, height: 40 },
    });
  });

  it("follows a reversed row from the right", () => {
    // row-reverse: sibling 0 sits on the right.
    const row = [box(0, 220, 0), box(1, 110, 0), box(2, 0, 0)];
    const flow = flowOf({ display: "flex", flexDirection: "row-reverse" });
    expect(dropTarget(row, { x: 300, y: 10 }, flow)).toEqual({
      index: 0,
      line: { x: 320, y: 0, width: 0, height: 40 },
    });
    expect(dropTarget(row, { x: 10, y: 10 }, flow)?.index).toBe(3);
  });

  it("lands in a column by the vertical middle", () => {
    const column = [box(0, 0, 0), box(1, 0, 50), box(2, 0, 100)];
    const flow = flowOf({ display: "flex", flexDirection: "column" });
    expect(dropTarget(column, { x: 50, y: 60 }, flow)).toEqual({
      index: 1,
      line: { x: 0, y: 50, width: 100, height: 0 },
    });
    expect(dropTarget(column, { x: 50, y: 80 }, flow)?.index).toBe(2);
    expect(dropTarget(column, { x: 50, y: 500 }, flow)?.index).toBe(3);
  });

  it("picks the wrapped line nearest the point, then the place in it", () => {
    // Two rows of two: 0 1 / 2 3, the dragged element already taken out.
    const wrapped = [box(0, 0, 0), box(1, 110, 0), box(2, 0, 50), box(3, 110, 50)];
    const flow = flowOf({ display: "flex", flexDirection: "row" });
    expect(dropTarget(wrapped, { x: 120, y: 60 }, flow)).toEqual({
      index: 3,
      line: { x: 110, y: 50, width: 0, height: 40 },
    });
    expect(dropTarget(wrapped, { x: 300, y: 10 }, flow)?.index).toBe(2);
    expect(dropTarget(wrapped, { x: 300, y: 300 }, flow)?.index).toBe(4);
  });

  it("works through grid cells of different heights", () => {
    const grid = [box(0, 0, 0, 100, 80), box(1, 110, 0, 100, 40), box(2, 0, 90, 100, 40)];
    const flow = flowOf({ display: "grid", flexDirection: "row" });
    expect(dropTarget(grid, { x: 150, y: 70 }, flow)?.index).toBe(1);
    expect(dropTarget(grid, { x: 20, y: 100 }, flow)?.index).toBe(2);
    expect(dropTarget(grid, { x: 180, y: 110 }, flow)?.index).toBe(3);
    expect(dropTarget([], { x: 0, y: 0 }, flow)).toBeNull();
  });

  it("counts siblings without the dragged one, keeping those that do not render", () => {
    const rects = {
      a: [{ x: 0, y: 0, width: 10, height: 10 }],
      c: [{ x: 0, y: 0, width: 0, height: 0 }],
      d: [{ x: 0, y: 20, width: 10, height: 10 }],
    };
    expect(dropSiblings(["a", "b", "c", "d"], "b", rects)).toEqual([
      { index: 0, rect: rects.a[0] },
      { index: 2, rect: rects.d[0] },
    ]);
  });

  it("moves an absolute element from its computed offset", () => {
    expect(movedOffset("12px", 30.4)).toBe("42px");
    expect(movedOffset("auto", -5)).toBe("-5px");
    expect(movedOffset(undefined, 3)).toBe("3px");
  });

  it("keeps the side an absolute element is anchored to", () => {
    const computed = { top: "10px", right: "20px", bottom: "30px", left: "40px" };
    expect(movedPosition(computed, {}, 5, 6)).toEqual({ top: "16px", left: "45px" });
    expect(movedPosition(computed, { right: "20px", bottom: "30px" }, 5, 6)).toEqual({
      bottom: "24px",
      right: "15px",
    });
    expect(movedPosition(computed, { left: "0", right: "20px" }, 5, 6)).toEqual({
      top: "16px",
      left: "45px",
    });
    expect(movedPosition(computed, null, -5, 0)).toEqual({ top: "10px", left: "35px" });
  });

  it("follows a row that runs backwards (direction: rtl) from where its siblings render", () => {
    const row = [box(0, 220, 0), box(1, 110, 0), box(2, 0, 0)];
    const flow = flowOf({ display: "flex", flexDirection: "row" });
    expect(dropTarget(row, { x: 300, y: 10 }, flow)?.index).toBe(0);
    expect(dropTarget(row, { x: 200, y: 10 }, flow)?.index).toBe(1);
    expect(dropTarget(row, { x: 150, y: 10 }, flow)?.index).toBe(2);
    expect(dropTarget(row, { x: 10, y: 10 }, flow)?.index).toBe(3);
  });

  it("flows a grid in columns when its second child renders under the first", () => {
    const parent = { display: "grid", flexDirection: "row" };
    const columns = [box(0, 0, 0), box(1, 0, 50), box(2, 110, 0), box(3, 110, 50)];
    expect(renderedFlow(parent, columns)).toEqual({ axis: "column", reverse: false });
    expect(dropTarget(columns, { x: 120, y: 60 }, renderedFlow(parent, columns))?.index).toBe(3);
    const rows = [box(0, 0, 0), box(1, 110, 0), box(2, 0, 50)];
    expect(renderedFlow(parent, rows)).toEqual({ axis: "row", reverse: false });
    expect(renderedFlow({ display: "flex", flexDirection: "row" }, columns).axis).toBe("row");
  });
});
