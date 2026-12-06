import { describe, expect, it } from "vitest";
import { shiftIndex, textChange } from "./text-binding";

describe("textChange", () => {
  it("finds the one replacement between two versions", () => {
    expect(textChange("hello", "hello")).toBeNull();
    expect(textChange("hello", "help me")).toEqual({ index: 3, remove: 2, insert: "p me" });
    expect(textChange("abc", "abxc")).toEqual({ index: 2, remove: 0, insert: "x" });
    expect(textChange("aaa", "aa")).toEqual({ index: 2, remove: 1, insert: "" });
    expect(textChange("", "new")).toEqual({ index: 0, remove: 0, insert: "new" });
  });
});

describe("shiftIndex", () => {
  it("moves the caret by text inserted or deleted before it, not after", () => {
    expect(shiftIndex(5, [{ insert: "ab" }])).toBe(7);
    expect(shiftIndex(5, [{ retain: 6 }, { insert: "ab" }])).toBe(5);
    expect(shiftIndex(5, [{ retain: 1 }, { delete: 2 }])).toBe(3);
    expect(shiftIndex(2, [{ retain: 1 }, { delete: 4 }])).toBe(1);
    expect(shiftIndex(0, [{ delete: 3 }])).toBe(0);
  });
});
