import { describe, expect, it } from "vitest";
import { cssName, dataAttributeName, normalizeCssNameOverride, slugify } from "./names";

const base = { id: "abc" };

describe("slugify", () => {
  it.each([
    ["color/brand/primary", "color-brand-primary"],
    ["Heading 1", "heading-1"],
    ["  Mixed/CASE  name ", "mixed-case-name"],
    ["a//b", "a-b"],
    ["café", "caf"],
  ])("%s -> %s", (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });
});

describe("cssName", () => {
  it("replaces slashes and lowercases", () => {
    expect(cssName({ ...base, name: "Color/Brand/Primary" })).toBe("--color-brand-primary");
  });

  it("uses a valid override, adding the prefix when missing", () => {
    expect(cssName({ ...base, name: "a/b", cssName: "--Brand" })).toBe("--Brand");
    expect(cssName({ ...base, name: "a/b", cssName: "brand" })).toBe("--brand");
  });

  it("ignores an invalid override", () => {
    expect(cssName({ ...base, name: "a/b", cssName: "bad name;" })).toBe("--a-b");
  });

  it("falls back to the id when the name has no usable characters", () => {
    expect(cssName({ ...base, name: "###" })).toBe("--abc");
  });
});

describe("normalizeCssNameOverride", () => {
  it("rejects empty and unsafe names", () => {
    expect(normalizeCssNameOverride("")).toBeUndefined();
    expect(normalizeCssNameOverride("--a;b")).toBeUndefined();
  });
});

describe("dataAttributeName", () => {
  it("is data- plus the custom property name without the dashes", () => {
    expect(dataAttributeName({ ...base, name: "flag/beta" })).toBe("data-flag-beta");
    expect(dataAttributeName({ ...base, name: "x", cssName: "--my-flag" })).toBe("data-my-flag");
  });
});
