import { describe, expect, it } from "vitest";
import { fillsByFlex, fixedSizeDecls, readSizeMode, sizeModeDecls } from "./size-mapping";

const ROW = { display: "flex", flexDirection: "row" };
const COLUMN = { display: "flex", flexDirection: "column" };
const BLOCK = { display: "block", flexDirection: "row" };

describe("size mapping", () => {
  it("fills with flex: 1 along the main axis of a flex parent, 100% otherwise", () => {
    expect(sizeModeDecls("width", "fill", {}, ROW, 0)).toEqual({ flex: "1", width: null });
    expect(sizeModeDecls("height", "fill", {}, COLUMN, 0)).toEqual({ flex: "1", height: null });
    expect(sizeModeDecls("width", "fill", {}, COLUMN, 0)).toEqual({ width: "100%" });
    expect(sizeModeDecls("height", "fill", {}, ROW, 0)).toEqual({ height: "100%" });
    expect(sizeModeDecls("width", "fill", {}, BLOCK, 0)).toEqual({ width: "100%" });
    expect(sizeModeDecls("width", "fill", {}, null, 0)).toEqual({ width: "100%" });
    expect(fillsByFlex("width", { display: "inline-flex", flexDirection: "row-reverse" })).toBe(
      true,
    );
    expect(fillsByFlex("height", { display: "inline-flex", flexDirection: "column-reverse" })).toBe(
      true,
    );
  });

  it("reads the mode from the declarations", () => {
    expect(readSizeMode("width", {}, ROW)).toBe("auto");
    expect(readSizeMode("width", { width: "fit-content" }, ROW)).toBe("hug");
    expect(readSizeMode("width", { width: "100%" }, BLOCK)).toBe("fill");
    expect(readSizeMode("width", { width: "240px" }, BLOCK)).toBe("fixed");
    expect(readSizeMode("width", { flex: "1" }, ROW)).toBe("fill");
    // flex: 1 grows along the row, not across it.
    expect(readSizeMode("height", { flex: "1" }, ROW)).toBe("auto");
    expect(readSizeMode("width", { flex: "1" }, BLOCK)).toBe("auto");
  });

  it("leaves a flex fill when switching to another mode or typing a size", () => {
    const fill = { flex: "1" };
    expect(sizeModeDecls("width", "hug", fill, ROW, 120)).toEqual({
      flex: null,
      width: "fit-content",
    });
    expect(sizeModeDecls("width", "fixed", fill, ROW, 120.4)).toEqual({
      flex: null,
      width: "120px",
    });
    expect(sizeModeDecls("width", "auto", fill, ROW, 120)).toEqual({ flex: null, width: null });
    expect(fixedSizeDecls("width", "80px", fill, ROW)).toEqual({ flex: null, width: "80px" });
    expect(fixedSizeDecls("width", "80px", {}, ROW)).toEqual({ width: "80px" });
    // A flex: 1 that does not fill this axis is not ours to remove.
    expect(sizeModeDecls("height", "hug", fill, ROW, 40)).toEqual({ height: "fit-content" });
  });
});
