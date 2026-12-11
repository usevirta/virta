/*
 * Appearance (04 · Visual editor, Appearance panel): background, border, radius, opacity and
 * shadows mapped between `managedCss` declarations and the panel's fields.
 */
import { colorToHex } from "../../../ui";
import { fieldToLength, lengthToField, splitImportant, withImportant } from "./layout-mapping";

export type StyleDecls = Record<string, string | null>;
type Styles = Readonly<Record<string, string>>;

/** Splits at top-level separators: never inside `rgb(…)`, `var(…)` or `calc(…)`. */
function splitTopLevel(value: string, separator: "," | " "): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth += 1;
    if (char === ")") depth = Math.max(0, depth - 1);
    const splits = depth === 0 && (separator === " " ? /\s/.test(char) : char === separator);
    if (splits) {
      if (current.trim() !== "") parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim() !== "") parts.push(current.trim());
  return parts;
}

/* Colors */

/** A color as the field shows it: transparent for no color, opaque `rgb()` as hex. */
export function colorToField(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (/^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(trimmed)) return "transparent";
  return colorToHex(trimmed) ?? trimmed;
}

const SAFE_COLOR =
  /^(#[0-9a-f]{3,8}|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([\w.,\s%/+-]*\)|[a-z]+)$/i;

/**
 * A color of the page (untrusted) for a swatch in the panel: only a plain color passes, so a
 * value can never make the panel load anything (`url(…)`, `image-set(…)`).
 */
export function safeSwatch(value: string): string {
  const trimmed = value.trim();
  return SAFE_COLOR.test(trimmed) ? trimmed : "transparent";
}

/** A typed color: empty removes the declaration. */
export function fieldToValue(input: string): string | null {
  const trimmed = input.trim();
  return trimmed === "" ? null : trimmed;
}

/* Background image */

/** `url("asset://x")` → `asset://x`; `none` → empty; gradients and the rest as written. */
export function imageToField(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (trimmed === "" || trimmed === "none") return "";
  const url = /^url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)"'\s]*))\s*\)$/.exec(
    trimmed,
  );
  if (!url) return trimmed;
  return (url[1] ?? url[2] ?? url[3] ?? "").replace(/\\(.)/g, "$1");
}

/** An address becomes `url("…")`; CSS image values (`url()`, gradients, `var()`) stay as typed. */
export function fieldToImage(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  if (/^(url|var|[a-z-]*gradient|image-set)\(/i.test(trimmed) || trimmed === "none") return trimmed;
  return `url("${trimmed.replace(/["\\]/g, "\\$&").replace(/[\n\r\f]/g, "")}")`;
}

/* Border */

export type BorderSide = "all" | "top" | "right" | "bottom" | "left";
export const BORDER_SIDES: readonly Exclude<BorderSide, "all">[] = [
  "top",
  "right",
  "bottom",
  "left",
];
export type BorderPart = "width" | "style" | "color";
export const BORDER_STYLES = ["none", "solid", "dashed", "dotted", "double"] as const;

/** `border-width` for all sides, `border-top-width` for one. */
export function borderProperty(side: BorderSide, part: BorderPart): string {
  return side === "all" ? `border-${part}` : `border-${side}-${part}`;
}

/**
 * What is declared for one side, or for all sides: the shorthand, or the side longhands when all
 * four say the same (a color bound on every side reads as bound under "All").
 */
export function declaredBorder(
  side: BorderSide,
  part: BorderPart,
  declared: Styles,
): string | undefined {
  if (side !== "all") return declared[borderProperty(side, part)];
  const shorthand = declared[borderProperty("all", part)];
  const sides = BORDER_SIDES.map((each) => declared[borderProperty(each, part)]);
  if (sides.every((value) => value === undefined)) return shorthand;
  const [first] = sides;
  return first !== undefined && sides.every((value) => value === first) ? first : undefined;
}

/** What one side (or all sides: the top's, as the shorthand would set them) has now. */
export function readBorder(
  side: BorderSide,
  declared: Styles,
  computed: Styles,
): Record<BorderPart, string> {
  const read = (part: BorderPart) =>
    declaredBorder(side, part, declared) ??
    computed[borderProperty(side === "all" ? "top" : side, part)] ??
    "";
  return {
    width: lengthToField(read("width")),
    style: read("style"),
    color: colorToField(read("color")),
  };
}

/** All sides write the shorthand and drop the side longhands of that part; a side its longhand. */
export function borderDecls(side: BorderSide, part: BorderPart, value: string | null): StyleDecls {
  if (side !== "all") return { [borderProperty(side, part)]: value };
  const decls: StyleDecls = { [borderProperty("all", part)]: value };
  for (const each of BORDER_SIDES) decls[borderProperty(each, part)] = null;
  return decls;
}

/* Radius */

export type Corner = "top-left" | "top-right" | "bottom-right" | "bottom-left";
export const CORNERS: readonly Corner[] = ["top-left", "top-right", "bottom-right", "bottom-left"];

export type RadiusState = {
  corners: readonly [string, string, string, string];
  linked: boolean;
};

export function readRadius(declared: Styles, computed: Styles): RadiusState {
  const shorthand =
    declared["border-radius"] === undefined
      ? undefined
      : splitImportant(declared["border-radius"]).value;
  const parts =
    shorthand !== undefined && !shorthand.includes("/") ? splitTopLevel(shorthand, " ") : [];
  const [a, b = a, c = a, d = b] = parts;
  const fromShorthand = parts.length > 0 && parts.length <= 4 ? [a, b, c, d] : [];
  const [tl = "", tr = "", br = "", bl = ""] = CORNERS.map((corner, index) =>
    lengthToField(
      declared[`border-${corner}-radius`] ??
        fromShorthand[index] ??
        computed[`border-${corner}-radius`] ??
        "",
    ),
  );
  return { corners: [tl, tr, br, bl], linked: tl === tr && tl === br && tl === bl };
}

export function radiusDecls(input: string): StyleDecls {
  const decls: StyleDecls = { "border-radius": fieldToLength(input) };
  for (const corner of CORNERS) decls[`border-${corner}-radius`] = null;
  return decls;
}

export function cornerDecls(corner: Corner, input: string): StyleDecls {
  return { [`border-${corner}-radius`]: fieldToLength(input) };
}

/* Opacity */

/** Opacity as a whole percentage; 100 when unset or unreadable. */
export function readOpacity(value: string | undefined): number {
  const trimmed = (value ?? "").trim();
  const number = trimmed.endsWith("%")
    ? Number.parseFloat(trimmed) / 100
    : Number.parseFloat(trimmed);
  return Number.isFinite(number) ? Math.round(Math.min(1, Math.max(0, number)) * 100) : 100;
}

export function opacityDecls(percent: number): StyleDecls {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));
  return { opacity: String(clamped / 100) };
}

/* Shadows */

export type Shadow = {
  inset: boolean;
  x: string;
  y: string;
  blur: string;
  spread: string;
  color: string;
};

const LENGTH = /^(-?(\d+\.?\d*|\.\d+)([a-z]+|%)?|calc\(.*\))$/i;

export const NEW_SHADOW: Shadow = {
  inset: false,
  x: "0px",
  y: "4px",
  blur: "12px",
  spread: "0px",
  color: "rgba(0, 0, 0, 0.15)",
};

/**
 * The shadows of a `box-shadow` value, in order; [] for `none`; null when it cannot be edited as
 * a list (a `var()` for the whole value or a length, keywords the panel does not know). A
 * trailing `!important` is left out here and kept by `shadowDecls`.
 */
export function parseShadows(value: string | undefined): Shadow[] | null {
  const trimmed = splitImportant(value ?? "").value;
  if (trimmed === "" || trimmed === "none") return [];
  const shadows: Shadow[] = [];
  for (const layer of splitTopLevel(trimmed, ",")) {
    const lengths: string[] = [];
    const colors: string[] = [];
    let inset = false;
    let trailingVar = false;
    const tokens = splitTopLevel(layer, " ");
    for (const [index, token] of tokens.entries()) {
      if (token.toLowerCase() === "inset") inset = true;
      else if (LENGTH.test(token)) lengths.push(token);
      else if (/^var\(/i.test(token)) {
        // A var() first is the color (the computed form puts it there). Last, it is the color
        // only after all four lengths: after two or three it could be the blur or the spread.
        if (index !== 0 && index !== tokens.length - 1) return null;
        if (index !== 0) trailingVar = true;
        colors.push(token);
      } else colors.push(token);
    }
    if (trailingVar && lengths.length < 4) return null;
    if (lengths.length < 2 || lengths.length > 4 || colors.length > 1) return null;
    const [x = "0px", y = "0px", blur = "0px", spread = "0px"] = lengths;
    shadows.push({ inset, x, y, blur, spread, color: colors[0] ?? "currentcolor" });
  }
  return shadows;
}

export function serializeShadows(shadows: readonly Shadow[]): string {
  if (shadows.length === 0) return "none";
  return shadows
    .map((shadow) =>
      [shadow.inset ? "inset" : null, shadow.x, shadow.y, shadow.blur, shadow.spread, shadow.color]
        .filter((part) => part !== null)
        .join(" "),
    )
    .join(", ");
}

/**
 * Writes the list, keeping a declared `!important`. No shadow left writes `none`: removing the
 * declaration would bring back a shadow set by the page's CSS or a wider breakpoint.
 */
export function shadowDecls(shadows: readonly Shadow[], declared: Styles): StyleDecls {
  const important = splitImportant(declared["box-shadow"] ?? "").important;
  return { "box-shadow": withImportant(serializeShadows(shadows), important) };
}
/** A typed shadow length: a bare number is pixels, empty is 0. */
export function fieldToShadowLength(input: string): string {
  return fieldToLength(input) ?? "0px";
}
