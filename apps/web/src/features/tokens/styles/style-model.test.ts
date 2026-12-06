import { describe, expect, it } from "vitest";
import { freshStyleName, moveItem, parseLineHeight, parseNumber } from "./style-model";

describe("style-model", () => {
  it("moves an item and ignores out-of-range moves", () => {
    expect(moveItem(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveItem(["a", "b", "c"], 2, 1)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    expect(moveItem(["a", "b"], 1, 2)).toEqual(["a", "b"]);
  });

  it("picks the next free style name by slug", () => {
    expect(freshStyleName("new-style", [])).toBe("new-style");
    expect(freshStyleName("new-style", ["New Style", "new-style-2"])).toBe("new-style-3");
  });

  it("parses numbers and line heights", () => {
    expect(parseNumber(" 12 ")).toBe(12);
    expect(parseNumber("")).toBeUndefined();
    expect(parseNumber("abc")).toBeUndefined();
    expect(parseLineHeight("24")).toBe(24);
    expect(parseLineHeight("normal")).toBe("normal");
    expect(parseLineHeight("<b>")).toBeUndefined();
  });
});
