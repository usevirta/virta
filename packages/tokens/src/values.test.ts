import { describe, expect, it } from "vitest";
import { isSafeColor, isSafeFontFamily, isSafeLineHeight } from "./values";

describe("raw value grammars", () => {
  it("accepts valid colors", () => {
    for (const color of [
      "#fff",
      "#ffff",
      "#2a5bd7",
      "#2A5BD780",
      "red",
      "RebeccaPurple",
      "transparent",
      "currentColor",
      "rgb(0, 128, 255)",
      "rgba(0, 0, 0, 0.5)",
      "rgb(0 0 0 / 50%)",
      "hsl(210deg 50% 40%)",
      "hsla(210, 50%, 40%, .3)",
      "lab(52.2% 40.1 59.9)",
      "lch(52% 72 56 / 0.5)",
      "oklab(0.63 0.22 0.13)",
      "oklch(70% 0.1 250 / none)",
      "lch(52% 72 56deg)",
      "oklch(70% 0.1 0.5turn)",
      "hsl(1rad, 50%, 40%)",
      "color(display-p3 1 0.5 0)",
      "color(srgb 0.1 0.2 0.3 / 80%)",
    ]) {
      expect(isSafeColor(color), color).toBe(true);
    }
  });

  it("rejects malformed or unsupported colors", () => {
    for (const color of [
      "",
      "#ff",
      "#ggg",
      "frog",
      "rgb(bogus)",
      "rgb(bogus bogus bogus)",
      "rgb(0, 0)",
      "rgb(0 0 0 0)",
      "rgb(0, 0, 0",
      "rgb(0 0 0 / 1 / 2)",
      "lab(1, 2, 3)",
      "color(1 2 3)",
      "color(nope 1 2 3)",
      "red;",
      "red\\",
      "red !important",
      "url(x)",
      "rgb(calc(1) 0 0)",
      "rgb(1deg 2deg 3deg)",
      "rgb(1deg, 2, 3)",
      "rgba(0, 0, 0, 1turn)",
      "rgb(0 0 0 / 1deg)",
      "hsl(10 20deg 30%)",
      "lab(1deg 2 3)",
      "oklch(70% 0.1deg 250)",
      "color(srgb 1deg 0 0)",
    ]) {
      expect(isSafeColor(color), color).toBe(false);
    }
  });

  it("accepts line heights with CSS units only", () => {
    for (const value of ["normal", "1.5", ".9", "150%", "24px", "1.2em", "2rem", "1lh"]) {
      expect(isSafeLineHeight(value), value).toBe(true);
    }
    for (const value of ["2frog", "1.5 !important", "px", "-1px", "1e", "24 px", "normal;"]) {
      expect(isSafeLineHeight(value), value).toBe(false);
    }
  });

  it("accepts font family lists without escapes", () => {
    expect(isSafeFontFamily('"Inter Var", system-ui, sans-serif')).toBe(true);
    expect(isSafeFontFamily('"Inter\\", serif')).toBe(false);
    expect(isSafeFontFamily("Inter; color: red")).toBe(false);
  });
});
