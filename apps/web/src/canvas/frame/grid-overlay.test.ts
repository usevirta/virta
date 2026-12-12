import {
  addMode,
  createCollection,
  createGridStyle,
  createVariable,
  readTokenSet,
  setValue,
} from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { tokenFixture } from "../../features/tokens/test-fixture";
import { gridColumns, resolveGridGeometry, sortedGridStyles } from "./grid-overlay";
import type { StyleId } from "@virta/schema";

describe("gridColumns", () => {
  it("lays out the columns across the frame inside the margins", () => {
    // 1440 wide, 12 columns, 24 gutter, 32 margin: (1440 - 64 - 11 * 24) / 12 = 92.67.
    const columns = gridColumns(1440, { columns: 12, gutter: 24, margin: 32 });
    expect(columns).toHaveLength(12);
    expect(columns[0]?.x).toBe(32);
    expect(columns[0]?.width).toBeCloseTo(92.667, 3);
    expect(columns[1]?.x).toBeCloseTo(32 + 92.667 + 24, 3);
    const last = columns.at(-1)!;
    expect(last.x + last.width).toBeCloseTo(1440 - 32, 6);
  });

  it("centers a box at most the max width, the margins inside it", () => {
    // Box 1200 centered in 1440: offset 120; content 1200 - 2 * 20 = 1160; columns (1160 - 3 * 40) / 4 = 260.
    expect(gridColumns(1440, { columns: 4, gutter: 40, margin: 20, maxWidth: 1200 })).toEqual([
      { x: 140, width: 260 },
      { x: 440, width: 260 },
      { x: 740, width: 260 },
      { x: 1040, width: 260 },
    ]);
    // Narrower than the max width: the frame is the box.
    expect(gridColumns(375, { columns: 2, gutter: 15, margin: 0, maxWidth: 1200 })).toEqual([
      { x: 0, width: 180 },
      { x: 195, width: 180 },
    ]);
  });

  it("overflows as the CSS does when margins or gutters do not fit", () => {
    // Margins wider than the frame: the box grows to both margins, zero-wide content.
    expect(gridColumns(100, { columns: 1, gutter: 10, margin: 80 })).toEqual([{ x: 80, width: 0 }]);
    // The box never gets narrower than its margins, even under a smaller max width.
    expect(gridColumns(100, { columns: 1, gutter: 0, margin: 80, maxWidth: 60 })).toEqual([
      { x: 80, width: 0 },
    ]);
    // A box wider than the max width but narrower than the frame stays centered.
    expect(gridColumns(1440, { columns: 1, gutter: 0, margin: 700, maxWidth: 1200 })).toEqual([
      { x: 720, width: 0 },
    ]);
    // Gutters wider than the content: zero-wide columns a full gutter apart, past the box.
    expect(gridColumns(100, { columns: 3, gutter: 100, margin: 0 })).toEqual([
      { x: 0, width: 0 },
      { x: 100, width: 0 },
      { x: 200, width: 0 },
    ]);
    expect(gridColumns(100, { columns: 0, gutter: 0, margin: 0 })).toEqual([]);
  });
});

describe("resolveGridGeometry", () => {
  it("resolves bound gutter and margin in the frame's modes", () => {
    const { project } = tokenFixture();
    const { collectionId, modeId } = createCollection(
      project,
      { name: "Spacing", modeName: "Comfortable" },
      "user",
    );
    const compact = addMode(project, collectionId, "Compact", "user");
    const gutter = createVariable(
      project,
      collectionId,
      { name: "gutter", type: "number" },
      "user",
    );
    setValue(project, collectionId, gutter.id, modeId, 24, "user");
    setValue(project, collectionId, gutter.id, compact, 12, "user");
    const style = createGridStyle(
      project,
      { name: "Desktop", columns: 12, gutter: { var: gutter.id }, margin: 32, maxWidth: 1200 },
      "user",
    );
    const tokens = readTokenSet(project).tokens;
    expect(resolveGridGeometry(tokens, style.id, {})).toEqual({
      columns: 12,
      gutter: 24,
      margin: 32,
      maxWidth: 1200,
    });
    expect(resolveGridGeometry(tokens, style.id, { [collectionId]: compact })?.gutter).toBe(12);
    expect(resolveGridGeometry(tokens, "missing00001" as StyleId, {})).toBeNull();
    expect(sortedGridStyles(tokens).map((entry) => entry.name)).toContain("Desktop");
  });
});
