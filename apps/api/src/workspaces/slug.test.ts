import { describe, expect, it } from "vitest";
import { SlugSchema, SLUG_MAX_LENGTH, slugify, withRandomSuffix } from "./slug";

describe("slugify", () => {
  it("lowercases, folds accents and collapses separators", () => {
    expect(slugify("  Café  del Mar!! ")).toBe("cafe-del-mar");
  });

  it("falls back when nothing usable remains", () => {
    expect(slugify("日本語 ***")).toBe("workspace");
  });

  it("leaves room for a collision suffix and never ends with a hyphen", () => {
    const slug = slugify(`${"a".repeat(38)} bbbbbb`);
    expect(slug.length).toBeLessThanOrEqual(SLUG_MAX_LENGTH - 7);
    expect(slug.endsWith("-")).toBe(false);
    expect(SlugSchema.safeParse(withRandomSuffix(slug)).success).toBe(true);
  });
});

describe("SlugSchema", () => {
  it("rejects malformed slugs", () => {
    for (const bad of ["", "-a", "a-", "a--b", "A", "a b", "a".repeat(SLUG_MAX_LENGTH + 1)]) {
      expect(SlugSchema.safeParse(bad).success).toBe(false);
    }
    expect(SlugSchema.safeParse("my-team-2").success).toBe(true);
  });
});
