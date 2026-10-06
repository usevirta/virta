import { describe, expect, it } from "vitest";
import { isSourceDoc } from "./subdocs";

describe("isSourceDoc", () => {
  it.each([
    ["page", true],
    ["component", true],
    ["project", false],
    ["library", false],
  ] as const)("%s -> %s", (kind, expected) => {
    expect(isSourceDoc(kind)).toBe(expected);
  });
});
