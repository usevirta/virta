/*
 * Typography (04 · Visual editor, Typography panel): font, size, line height, letter spacing,
 * alignment, transform, decoration and color mapped between declarations and fields.
 */
import { fieldToLength, lengthToField } from "./layout-mapping";

export const FONT_WEIGHTS = ["100", "200", "300", "400", "500", "600", "700", "800", "900"];
export const TEXT_ALIGNS = ["left", "center", "right", "justify"] as const;
export type TextAlign = (typeof TEXT_ALIGNS)[number];
export const TEXT_TRANSFORMS = ["none", "uppercase", "lowercase", "capitalize"] as const;
export const TEXT_DECORATIONS = ["none", "underline", "line-through", "overline"] as const;

const NUMBER = /^-?(\d+\.?\d*|\.\d+)$/;

/**
 * Line height as the field shows it: a unitless multiplier as written (`1.5`), a length with its
 * unit (`24px`, so it is not read back as 24 times the size), `normal` as is.
 */
export function lineHeightToField(value: string | undefined): string {
  return (value ?? "").trim();
}

/** A typed line height: a bare number is a unitless multiplier, a length is kept, empty removes. */
export function fieldToLineHeight(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  return NUMBER.test(trimmed) ? String(Number(trimmed)) : trimmed;
}

/** Letter spacing: pixels without the unit, `normal` as 0. */
export function letterSpacingToField(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  return trimmed === "normal" ? "0" : lengthToField(trimmed);
}

/** A typed size or spacing: a bare number is pixels. */
export const fieldToTextLength = fieldToLength;

/** `start` and `end` (the initial values) read as left and right; other values as they are. */
export function readTextAlign(value: string | undefined): TextAlign | null {
  const trimmed = (value ?? "").trim();
  if (trimmed === "start" || trimmed === "") return "left";
  if (trimmed === "end") return "right";
  return (TEXT_ALIGNS as readonly string[]).includes(trimmed) ? (trimmed as TextAlign) : null;
}
