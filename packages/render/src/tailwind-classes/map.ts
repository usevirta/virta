/*
 * Tailwind v4 utilities for the declarations the visual editor writes, and back (04 · Visual
 * editor, M2-12). A declaration becomes the utility of its property when a scale step matches
 * (`padding: 16px` → `p-4`), an arbitrary value otherwise (`p-[13px]`, `bg-[var(--brand)]`), and
 * an arbitrary property for anything without a utility (`[border-left-style:dashed]`). Reading
 * goes the other way: a utility class gives the declarations it stands for.
 *
 * Breakpoints: the project's non-default breakpoints are media blocks of the managed sheet, so a
 * class for one of them carries a variant of the same query: `[@media(max-width:390px)]:p-4` for
 * `@media (max-width: 390px)` (Tailwind's `max-[390px]:` is `width < 390px`, which misses the
 * breakpoint's own width), `min-[1440px]:` for a wider one; the default breakpoint has none.
 *
 * Theme: names a Tailwind import defines in `@theme` (`--color-brand`) read as their variable
 * (`bg-brand` → `var(--color-brand)`), see `tailwindTheme`.
 */

/** A utility class split into its parts: `max-[390px]:p-4!` → variant, base, important. */
export type ParsedClass = { variant: string; base: string; important: boolean };

/** Declarations a utility stands for: property → value (without priority). */
export type UtilityDeclarations = Readonly<Record<string, string>>;

const px = (n: number) => `${n}px`;

/** Splits off the variants (before the last top-level `:`) and the `!` priority. */
export function parseClass(name: string): ParsedClass {
  let depth = 0;
  let split = -1;
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    if (c === "[" || c === "(") depth += 1;
    else if (c === "]" || c === ")") depth -= 1;
    else if (c === ":" && depth === 0) split = i;
  }
  const variant = split < 0 ? "" : name.slice(0, split);
  let base = name.slice(split + 1);
  let important = false;
  if (base.endsWith("!")) {
    important = true;
    base = base.slice(0, -1);
  } else if (base.startsWith("!")) {
    important = true;
    base = base.slice(1);
  }
  return { variant, base, important };
}

/* ---------------------------------------------------------------------------------------------
 * Arbitrary values: spaces are written as `_`, a literal `_` as `\_`; double quotes become single
 * ones so the class survives inside a double-quoted attribute.
 */

export function encodeArbitrary(value: string): string {
  const quoted = value.includes("'") ? value : value.replace(/"/g, "'");
  return quoted
    .trim()
    .replace(/_/g, "\\_")
    .replace(/\s*,\s*/g, ",")
    .replace(/\s+/g, "_");
}

export function decodeArbitrary(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "\\" && value[i + 1] === "_") {
      out += "_";
      i += 1;
    } else out += c === "_" ? " " : c;
  }
  return out;
}

/** Data type hints of arbitrary values (`text-[color:var(--x)]`). */
const HINT = /^(color|length|number|percentage|family-name|image|url|line-width|angle|any):/;

type Arbitrary = { hint: string | null; value: string };

/** The value of `prefix-[…]` or `prefix-(--var)`, or null when `rest` is not one. */
function arbitrary(rest: string): Arbitrary | null {
  if (rest.startsWith("[") && rest.endsWith("]")) {
    const inner = rest.slice(1, -1);
    const hint = HINT.exec(inner);
    const body = hint ? inner.slice(hint[0].length) : inner;
    return body === "" ? null : { hint: hint?.[1] ?? null, value: decodeArbitrary(body) };
  }
  if (rest.startsWith("(") && rest.endsWith(")")) {
    const inner = rest.slice(1, -1);
    const hint = HINT.exec(inner);
    const body = hint ? inner.slice(hint[0].length) : inner;
    return /^--[\w-]+$/.test(body) ? { hint: hint?.[1] ?? null, value: `var(${body})` } : null;
  }
  return null;
}

const COLOR_LITERAL =
  /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix)\(.*\)|transparent|currentcolor)$/i;
const LENGTH_LITERAL =
  /^-?(\d+\.?\d*|\.\d+)(px|rem|em|%|vh|vw|svh|dvh|ch|ex|pt)?$|^(calc|min|max|clamp)\(/i;

const isVar = (value: string) => /^var\(/i.test(value.trim());
const readsVar = (value: string) => /\bvar\(/i.test(value);

/* ---------------------------------------------------------------------------------------------
 * Scales: how a family's step names read as values, and which value writes as a step.
 */

type Scale = {
  /** The step name for a value, or null when no step matches. */
  name: (value: string) => string | null;
  /** The value of a step name, or null when the name is not a step. */
  value: (name: string) => string | null;
};

/** A table of names ↔ values; the first name of a value wins when writing. */
function table(
  entries: Readonly<Record<string, string>>,
  aliases: Record<string, string> = {},
): Scale {
  const byValue = new Map<string, string>();
  for (const [name, value] of Object.entries(entries)) {
    if (!byValue.has(value)) byValue.set(value, name);
  }
  return {
    name: (value) => byValue.get(aliases[value.trim()] ?? value.trim()) ?? null,
    value: (name) => entries[name] ?? null,
  };
}

/** `Npx` or `Nrem` as px, or null. */
function toPx(value: string): number | null {
  const match = /^(-?\d*\.?\d+)(px|rem)?$/.exec(value.trim());
  if (!match) return null;
  const n = Number(match[1]);
  if (match[2] === undefined) return n === 0 ? 0 : null;
  return match[2] === "rem" ? n * 16 : n;
}

const STEP = /^\d+(\.\d+)?$/;

/** The spacing scale: `n` is n × 0.25rem (4px); steps of half a unit are written, `px` is 1px. */
function spacing(extra: Readonly<Record<string, string>> = {}): Scale {
  const named = table(extra);
  return {
    name: (value) => {
      const fromTable = named.name(value);
      if (fromTable !== null) return fromTable;
      const n = toPx(value);
      if (n === null || n < 0) return null;
      if (n === 1) return "px";
      const steps = n / 4;
      return Number.isInteger(steps * 2) ? String(steps) : null;
    },
    value: (name) => {
      const fromTable = named.value(name);
      if (fromTable !== null) return fromTable;
      if (name === "px") return "1px";
      if (!STEP.test(name)) return null;
      const n = Number(name) * 4;
      return Number.isFinite(n) ? px(n) : null;
    },
  };
}

const SIZE_KEYWORDS = {
  auto: "auto",
  full: "100%",
  fit: "fit-content",
  min: "min-content",
  max: "max-content",
};
const FRACTION = /^(\d+)\/(\d+)$/;

/** Widths and heights: the spacing scale, keywords and fractions (read only). */
function size(screen: string): Scale {
  const base = spacing({ ...SIZE_KEYWORDS, screen });
  return {
    name: base.name,
    value: (name) => {
      const fraction = FRACTION.exec(name);
      if (fraction) {
        const ratio = (Number(fraction[1]) / Number(fraction[2])) * 100;
        return Number.isFinite(ratio) ? `${Number(ratio.toFixed(6))}%` : null;
      }
      return base.value(name);
    },
  };
}

const MAX_WIDTH_NAMES = [
  "3xs",
  "2xs",
  "xs",
  "sm",
  "md",
  "lg",
  "xl",
  "2xl",
  "3xl",
  "4xl",
  "5xl",
  "6xl",
  "7xl",
];

/** max-width also reads the container scale (`max-w-md` → `var(--container-md)`). */
function maxWidth(): Scale {
  const base = size("100vw");
  return {
    name: (value) => (value.trim() === "none" ? "none" : base.name(value)),
    value: (name) =>
      name === "none"
        ? "none"
        : MAX_WIDTH_NAMES.includes(name)
          ? `var(--container-${name})`
          : base.value(name),
  };
}

const RADIUS = table(
  {
    none: "0px",
    xs: "2px",
    sm: "4px",
    md: "6px",
    lg: "8px",
    xl: "12px",
    "2xl": "16px",
    "3xl": "24px",
    "4xl": "32px",
    full: "9999px",
  },
  {
    "0": "0px",
    "0.125rem": "2px",
    "0.25rem": "4px",
    "0.375rem": "6px",
    "0.5rem": "8px",
    "0.75rem": "12px",
    "1rem": "16px",
    "1.5rem": "24px",
    "2rem": "32px",
  },
);
/** Bare `rounded` (no step) is 0.25rem. */
const RADIUS_BARE = "4px";

const FONT_SIZE = table(
  {
    xs: "12px",
    sm: "14px",
    base: "16px",
    lg: "18px",
    xl: "20px",
    "2xl": "24px",
    "3xl": "30px",
    "4xl": "36px",
    "5xl": "48px",
    "6xl": "60px",
    "7xl": "72px",
    "8xl": "96px",
    "9xl": "128px",
  },
  {
    "0.75rem": "12px",
    "0.875rem": "14px",
    "1rem": "16px",
    "1.125rem": "18px",
    "1.25rem": "20px",
    "1.5rem": "24px",
  },
);

const FONT_WEIGHT = table({
  thin: "100",
  extralight: "200",
  light: "300",
  normal: "400",
  medium: "500",
  semibold: "600",
  bold: "700",
  extrabold: "800",
  black: "900",
});

const LEADING_NAMED = table({
  none: "1",
  tight: "1.25",
  snug: "1.375",
  normal: "1.5",
  relaxed: "1.625",
  loose: "2",
});
/** Line height: named multipliers, or spacing steps (`leading-6` is 24px). */
const LEADING: Scale = {
  name: (value) => {
    const trimmed = value.trim();
    if (/^\d*\.?\d+$/.test(trimmed)) return LEADING_NAMED.name(String(Number(trimmed)));
    return toPx(trimmed) === null ? null : spacing().name(trimmed);
  },
  value: (name) => LEADING_NAMED.value(name) ?? spacing().value(name),
};

const TRACKING = table(
  {
    tighter: "-0.05em",
    tight: "-0.025em",
    normal: "0em",
    wide: "0.025em",
    wider: "0.05em",
    widest: "0.1em",
  },
  { "0": "0em", "0px": "0em", normal: "0em" },
);

const BORDER_WIDTH: Scale = {
  name: (value) => {
    const n = toPx(value);
    if (n === null || n < 0 || !Number.isInteger(n)) return null;
    return n === 1 ? "" : String(n);
  },
  value: (name) => (name === "" ? "1px" : /^\d+$/.test(name) ? px(Number(name)) : null),
};

const OPACITY: Scale = {
  name: (value) => {
    const trimmed = value.trim();
    const percent = /^(\d*\.?\d+)%$/.exec(trimmed);
    const n = percent
      ? Number(percent[1])
      : /^\d*\.?\d+$/.test(trimmed)
        ? Number(trimmed) * 100
        : NaN;
    const rounded = Math.round(n * 1000) / 1000;
    return Number.isInteger(rounded) && rounded >= 0 && rounded <= 100 ? String(rounded) : null;
  },
  value: (name) => (/^\d+$/.test(name) && Number(name) <= 100 ? String(Number(name) / 100) : null),
};

const SHADOW = table({
  "2xs": "0 1px rgb(0 0 0 / 0.05)",
  xs: "0 1px 2px 0 rgb(0 0 0 / 0.05)",
  sm: "0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)",
  md: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
  lg: "0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)",
  xl: "0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1)",
  "2xl": "0 25px 50px -12px rgb(0 0 0 / 0.25)",
  none: "none",
});

const PALETTE = /^[a-z]+-(50|[1-9]00|950)$/;
/** Colors: keywords; palette steps read as their theme variable (`red-500`). */
const COLOR: Scale = {
  name: (value) => {
    const v = value.trim().toLowerCase();
    if (v === "transparent") return "transparent";
    if (v === "currentcolor") return "current";
    if (v === "inherit") return "inherit";
    return null;
  },
  value: (name) => {
    if (name === "transparent") return "transparent";
    if (name === "current") return "currentcolor";
    if (name === "inherit") return "inherit";
    if (name === "black" || name === "white") return `var(--color-${name})`;
    return PALETTE.test(name) ? `var(--color-${name})` : null;
  },
};

const NONE_ONLY = table({ none: "none" });

const GRID_TRACKS: Scale = {
  name: (value) => {
    const match = /^repeat\(\s*(\d+)\s*,\s*minmax\(\s*0(px)?\s*,\s*1fr\s*\)\s*\)$/.exec(
      value.trim(),
    );
    return match ? match[1]! : value.trim() === "none" ? "none" : null;
  },
  value: (name) =>
    /^\d+$/.test(name) ? `repeat(${name}, minmax(0, 1fr))` : name === "none" ? "none" : null,
};

/* ---------------------------------------------------------------------------------------------
 * Families: a prefix that writes one property with a scale, or arbitrary values.
 */

type ValueKind = "color" | "length" | "image" | "family" | "number" | "any";

type Family = {
  prefix: string;
  /** The property written (and read: a shorthand reads as itself). */
  property: string;
  scale: Scale;
  /** What an arbitrary value of this family is, to tell families of one prefix apart. */
  kind: ValueKind;
  /** Negative steps are written as `-prefix-n`. */
  negative?: boolean;
  /** The step written without a name (`border`, `rounded`): its value. */
  bare?: string;
  /** The `@theme` namespace of its named steps (`color` for `--color-brand`). */
  namespace?: string;
  /** Written only as a hinted arbitrary value: the named steps set more than the property. */
  arbitraryOnly?: boolean;
};

const SIDES = { t: "top", r: "right", b: "bottom", l: "left" } as const;
/** Border sides with more than one side, or a logical one (left to right). */
const BORDER_SIDES = { x: "inline", y: "block", s: "left", e: "right" } as const;
/** Radius sides and logical corners (left to right) → the property read as its corners. */
const RADIUS_SIDES = {
  t: "border-top-radius",
  r: "border-right-radius",
  b: "border-bottom-radius",
  l: "border-left-radius",
  s: "border-left-radius",
  e: "border-right-radius",
  ss: "border-top-left-radius",
  se: "border-top-right-radius",
  ee: "border-bottom-right-radius",
  es: "border-bottom-left-radius",
} as const;
const CORNERS = { tl: "top-left", tr: "top-right", br: "bottom-right", bl: "bottom-left" } as const;

function boxFamilies(prefix: "p" | "m", property: "padding" | "margin"): Family[] {
  const scale = spacing(property === "margin" ? { auto: "auto" } : {});
  const negative = property === "margin";
  return [
    { prefix, property, scale, kind: "length", negative, namespace: "spacing" },
    ...Object.entries(SIDES).map(([side, name]) => ({
      prefix: `${prefix}${side}`,
      property: `${property}-${name}`,
      scale,
      kind: "length" as const,
      negative,
      namespace: "spacing",
    })),
    {
      prefix: `${prefix}x`,
      property: `${property}-inline`,
      scale,
      kind: "length",
      negative,
      namespace: "spacing",
    },
    {
      prefix: `${prefix}y`,
      property: `${property}-block`,
      scale,
      kind: "length",
      negative,
      namespace: "spacing",
    },
  ];
}

const FAMILIES: readonly Family[] = [
  ...boxFamilies("p", "padding"),
  ...boxFamilies("m", "margin"),
  { prefix: "gap", property: "gap", scale: spacing(), kind: "length", namespace: "spacing" },
  {
    prefix: "gap-x",
    property: "column-gap",
    scale: spacing(),
    kind: "length",
    namespace: "spacing",
  },
  { prefix: "gap-y", property: "row-gap", scale: spacing(), kind: "length", namespace: "spacing" },
  { prefix: "w", property: "width", scale: size("100vw"), kind: "length" },
  { prefix: "h", property: "height", scale: size("100vh"), kind: "length" },
  { prefix: "min-w", property: "min-width", scale: size("100vw"), kind: "length" },
  { prefix: "min-h", property: "min-height", scale: size("100vh"), kind: "length" },
  {
    prefix: "max-w",
    property: "max-width",
    scale: maxWidth(),
    kind: "length",
    namespace: "container",
  },
  { prefix: "max-h", property: "max-height", scale: size("100vh"), kind: "length" },
  { prefix: "basis", property: "flex-basis", scale: size("100vw"), kind: "length" },
  { prefix: "grid-cols", property: "grid-template-columns", scale: GRID_TRACKS, kind: "any" },
  { prefix: "grid-rows", property: "grid-template-rows", scale: GRID_TRACKS, kind: "any" },
  {
    prefix: "rounded",
    property: "border-radius",
    scale: RADIUS,
    kind: "length",
    bare: RADIUS_BARE,
    namespace: "radius",
  },
  ...Object.entries(CORNERS).map(([corner, name]) => ({
    prefix: `rounded-${corner}`,
    property: `border-${name}-radius`,
    scale: RADIUS,
    kind: "length" as const,
    bare: RADIUS_BARE,
    namespace: "radius",
  })),
  { prefix: "border", property: "border-width", scale: BORDER_WIDTH, kind: "length", bare: "1px" },
  ...Object.entries(SIDES).map(([side, name]) => ({
    prefix: `border-${side}`,
    property: `border-${name}-width`,
    scale: BORDER_WIDTH,
    kind: "length" as const,
    bare: "1px",
  })),
  { prefix: "border", property: "border-color", scale: COLOR, kind: "color", namespace: "color" },
  ...Object.entries(SIDES).map(([side, name]) => ({
    prefix: `border-${side}`,
    property: `border-${name}-color`,
    scale: COLOR,
    kind: "color" as const,
    namespace: "color",
  })),
  // Sides and logical sides (left to right): several longhands per class, read as longhands.
  ...Object.entries(RADIUS_SIDES).map(([side, property]) => ({
    prefix: `rounded-${side}`,
    property,
    scale: RADIUS,
    kind: "length" as const,
    bare: RADIUS_BARE,
    namespace: "radius",
  })),
  ...Object.entries(BORDER_SIDES).flatMap(([side, name]) => [
    {
      prefix: `border-${side}`,
      property: `border-${name}-width`,
      scale: BORDER_WIDTH,
      kind: "length" as const,
      bare: "1px",
    },
    {
      prefix: `border-${side}`,
      property: `border-${name}-color`,
      scale: COLOR,
      kind: "color" as const,
      namespace: "color",
    },
  ]),
  { prefix: "bg", property: "background-color", scale: COLOR, kind: "color", namespace: "color" },
  { prefix: "bg", property: "background-image", scale: NONE_ONLY, kind: "image" },
  { prefix: "opacity", property: "opacity", scale: OPACITY, kind: "number" },
  { prefix: "shadow", property: "box-shadow", scale: SHADOW, kind: "any", namespace: "shadow" },
  {
    prefix: "font",
    property: "font-weight",
    scale: FONT_WEIGHT,
    kind: "number",
    namespace: "font-weight",
  },
  {
    prefix: "font",
    property: "font-family",
    scale: {
      name: () => null,
      value: (name) => (["sans", "serif", "mono"].includes(name) ? `var(--font-${name})` : null),
    },
    kind: "family",
    namespace: "font",
  },
  {
    prefix: "text",
    property: "font-size",
    scale: FONT_SIZE,
    kind: "length",
    namespace: "text",
    arbitraryOnly: true,
  },
  { prefix: "text", property: "color", scale: COLOR, kind: "color", namespace: "color" },
  {
    prefix: "leading",
    property: "line-height",
    scale: LEADING,
    kind: "any",
    namespace: "leading",
  },
  {
    prefix: "tracking",
    property: "letter-spacing",
    scale: TRACKING,
    kind: "length",
    negative: true,
    namespace: "tracking",
  },
];

/** Utilities without a value: the class is the whole declaration set. */
const KEYWORDS: Readonly<Record<string, UtilityDeclarations>> = {
  block: { display: "block" },
  "inline-block": { display: "inline-block" },
  inline: { display: "inline" },
  flex: { display: "flex" },
  "inline-flex": { display: "inline-flex" },
  grid: { display: "grid" },
  "inline-grid": { display: "inline-grid" },
  contents: { display: "contents" },
  "flow-root": { display: "flow-root" },
  table: { display: "table" },
  "list-item": { display: "list-item" },
  hidden: { display: "none" },
  "flex-row": { "flex-direction": "row" },
  "flex-row-reverse": { "flex-direction": "row-reverse" },
  "flex-col": { "flex-direction": "column" },
  "flex-col-reverse": { "flex-direction": "column-reverse" },
  "flex-wrap": { "flex-wrap": "wrap" },
  "flex-wrap-reverse": { "flex-wrap": "wrap-reverse" },
  "flex-nowrap": { "flex-wrap": "nowrap" },
  "justify-start": { "justify-content": "flex-start" },
  "justify-end": { "justify-content": "flex-end" },
  "justify-center": { "justify-content": "center" },
  "justify-between": { "justify-content": "space-between" },
  "justify-around": { "justify-content": "space-around" },
  "justify-evenly": { "justify-content": "space-evenly" },
  "justify-stretch": { "justify-content": "stretch" },
  "justify-normal": { "justify-content": "normal" },
  "items-start": { "align-items": "flex-start" },
  "items-end": { "align-items": "flex-end" },
  "items-center": { "align-items": "center" },
  "items-baseline": { "align-items": "baseline" },
  "items-stretch": { "align-items": "stretch" },
  "self-auto": { "align-self": "auto" },
  "self-start": { "align-self": "flex-start" },
  "self-end": { "align-self": "flex-end" },
  "self-center": { "align-self": "center" },
  "self-stretch": { "align-self": "stretch" },
  "self-baseline": { "align-self": "baseline" },
  "flex-1": { flex: "1" },
  "flex-auto": { flex: "auto" },
  "flex-initial": { flex: "0 auto" },
  "flex-none": { flex: "none" },
  grow: { "flex-grow": "1" },
  "grow-0": { "flex-grow": "0" },
  shrink: { "flex-shrink": "1" },
  "shrink-0": { "flex-shrink": "0" },
  "border-solid": { "border-style": "solid" },
  "border-dashed": { "border-style": "dashed" },
  "border-dotted": { "border-style": "dotted" },
  "border-double": { "border-style": "double" },
  "border-hidden": { "border-style": "hidden" },
  "border-none": { "border-style": "none" },
  "text-left": { "text-align": "left" },
  "text-center": { "text-align": "center" },
  "text-right": { "text-align": "right" },
  "text-justify": { "text-align": "justify" },
  "text-start": { "text-align": "start" },
  "text-end": { "text-align": "end" },
  uppercase: { "text-transform": "uppercase" },
  lowercase: { "text-transform": "lowercase" },
  capitalize: { "text-transform": "capitalize" },
  "normal-case": { "text-transform": "none" },
  underline: { "text-decoration-line": "underline" },
  overline: { "text-decoration-line": "overline" },
  "line-through": { "text-decoration-line": "line-through" },
  "no-underline": { "text-decoration-line": "none" },
  italic: { "font-style": "italic" },
  "not-italic": { "font-style": "normal" },
  static: { position: "static" },
  relative: { position: "relative" },
  absolute: { position: "absolute" },
  fixed: { position: "fixed" },
  sticky: { position: "sticky" },
  "overflow-auto": { overflow: "auto" },
  "overflow-hidden": { overflow: "hidden" },
  "overflow-clip": { overflow: "clip" },
  "overflow-visible": { overflow: "visible" },
  "overflow-scroll": { overflow: "scroll" },
};

/** Spellings of the same value that write the same keyword (`start` → `justify-start`). */
const KEYWORD_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "justify-content": { start: "flex-start", end: "flex-end" },
  "align-items": { start: "flex-start", end: "flex-end" },
  "align-self": { start: "flex-start", end: "flex-end" },
  flex: { "1 1 0%": "1", "1 1 0": "1", "1 1 0px": "1", "0 1 auto": "0 auto" },
  "text-transform": { "normal-case": "none" },
};

const KEYWORD_BY_DECLARATION = new Map<string, string>(
  Object.entries(KEYWORDS).flatMap(([name, decls]) => {
    const entries = Object.entries(decls);
    if (entries.length !== 1) return [];
    const [property, value] = entries[0]!;
    return [[`${property}:${value}`, name] as [string, string]];
  }),
);

/* ---------------------------------------------------------------------------------------------
 * Longhands: what a property sets, to know which utilities a write replaces.
 */

const BOX_SIDES = ["top", "right", "bottom", "left"] as const;
const CORNER_NAMES = Object.values(CORNERS);

const LONGHANDS: Readonly<Record<string, readonly string[]>> = {
  padding: BOX_SIDES.map((side) => `padding-${side}`),
  "padding-inline": ["padding-left", "padding-right"],
  "padding-block": ["padding-top", "padding-bottom"],
  margin: BOX_SIDES.map((side) => `margin-${side}`),
  "margin-inline": ["margin-left", "margin-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  "border-inline-width": ["border-left-width", "border-right-width"],
  "border-block-width": ["border-top-width", "border-bottom-width"],
  "border-inline-color": ["border-left-color", "border-right-color"],
  "border-block-color": ["border-top-color", "border-bottom-color"],
  // Two corners of a radius side (`rounded-t-lg`); not CSS properties, only read.
  "border-top-radius": ["border-top-left-radius", "border-top-right-radius"],
  "border-right-radius": ["border-top-right-radius", "border-bottom-right-radius"],
  "border-bottom-radius": ["border-bottom-right-radius", "border-bottom-left-radius"],
  "border-left-radius": ["border-top-left-radius", "border-bottom-left-radius"],
  gap: ["row-gap", "column-gap"],
  "border-radius": CORNER_NAMES.map((corner) => `border-${corner}-radius`),
  "border-width": BOX_SIDES.map((side) => `border-${side}-width`),
  "border-color": BOX_SIDES.map((side) => `border-${side}-color`),
  "border-style": BOX_SIDES.map((side) => `border-${side}-style`),
  border: BOX_SIDES.flatMap((side) => [
    `border-${side}-width`,
    `border-${side}-style`,
    `border-${side}-color`,
  ]),
  ...Object.fromEntries(
    BOX_SIDES.map((side) => [
      `border-${side}`,
      [`border-${side}-width`, `border-${side}-style`, `border-${side}-color`],
    ]),
  ),
  overflow: ["overflow-x", "overflow-y"],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  background: ["background-color", "background-image"],
};

/** The longhand properties a property sets (itself when it is one). */
export function longhandsOf(property: string): readonly string[] {
  return LONGHANDS[property] ?? [property];
}

/* ---------------------------------------------------------------------------------------------
 * Writing.
 */

/** Families of the same prefix that need a type hint to tell an arbitrary `var()` apart. */
const SHARED_PREFIXES = new Set(
  FAMILIES.filter(
    (family, i) => FAMILIES.findIndex((other) => other.prefix === family.prefix) !== i,
  ).map((family) => family.prefix),
);

const HINTS: Readonly<Record<ValueKind, string>> = {
  color: "color",
  length: "length",
  image: "image",
  family: "family-name",
  number: "number",
  any: "any",
};

function familyOf(property: string): Family | undefined {
  return FAMILIES.find((family) => family.property === property);
}

function stepClass(family: Family, name: string, negative: boolean): string {
  const base =
    name === "" && family.bare !== undefined ? family.prefix : `${family.prefix}-${name}`;
  return negative ? `-${base}` : base;
}

/**
 * `prefix-[value]`, with a type hint when the prefix is shared and the value reads a variable
 * (`text-[color:var(--x)]`, `border-[length:calc(var(--x)*1px)]`) or would read as another
 * family (`border-t-[color:red]`), and always for font families and font sizes
 * (`text-[length:14px]`).
 */
function arbitraryClass(family: Family, value: string): string {
  const encoded = encodeArbitrary(value);
  const plain = `${family.prefix}-[${encoded}]`;
  const always = family.kind === "family" || family.arbitraryOnly === true;
  if (!always && !SHARED_PREFIXES.has(family.prefix)) return plain;
  // Tailwind cannot infer the type of a `var()`, in a `calc()` too: shared prefixes name it.
  const readsBack = declarationsOf(plain)?.[family.property] !== undefined;
  if (!always && !readsVar(value) && readsBack) return plain;
  return `${family.prefix}-[${HINTS[family.kind]}:${encoded}]`;
}

/**
 * The utility (without variant or priority) for one declaration; `value` is already validated
 * and has no `!important`.
 */
export function utilityFor(property: string, value: string): string {
  const prop = property.trim();
  const trimmed = value.trim();
  const aliased = KEYWORD_ALIASES[prop]?.[trimmed] ?? trimmed;
  const keyword = KEYWORD_BY_DECLARATION.get(`${prop}:${aliased}`);
  if (keyword) return keyword;
  const family = familyOf(prop);
  if (family?.arbitraryOnly) return arbitraryClass(family, trimmed);
  if (family) {
    const step = family.scale.name(trimmed);
    if (step !== null && (step !== "" || family.bare !== undefined)) {
      return stepClass(family, step, false);
    }
    if (family.negative && trimmed.startsWith("-")) {
      const positive = family.scale.name(trimmed.slice(1));
      if (positive !== null && positive !== "") return stepClass(family, positive, true);
    }
    return arbitraryClass(family, trimmed);
  }
  return `[${prop}:${encodeArbitrary(trimmed)}]`;
}

/* ---------------------------------------------------------------------------------------------
 * Reading.
 */

function accepts(family: Family, value: Arbitrary): boolean {
  if (value.hint !== null) return HINTS[family.kind] === value.hint || value.hint === "any";
  if (!SHARED_PREFIXES.has(family.prefix)) return true;
  const v = value.value.trim();
  switch (family.kind) {
    case "color":
      return COLOR_LITERAL.test(v) || isVar(v);
    case "length":
      return LENGTH_LITERAL.test(v);
    case "image":
      return /^(url|(repeating-)?(linear|radial|conic)-gradient|image-set)\(/i.test(v);
    case "number":
      return /^\d+$/.test(v);
    default:
      return true;
  }
}

/** Properties read as their longhands, so the panels see them (`px-4` → left and right). */
const READ_AS_LONGHANDS = new Set([
  "padding-inline",
  "padding-block",
  "margin-inline",
  "margin-block",
  "border-inline-width",
  "border-block-width",
  "border-inline-color",
  "border-block-color",
  "border-top-radius",
  "border-right-radius",
  "border-bottom-radius",
  "border-left-radius",
]);

function declaration(property: string, value: string): UtilityDeclarations {
  if (!READ_AS_LONGHANDS.has(property)) return { [property]: value };
  return Object.fromEntries(longhandsOf(property).map((longhand) => [longhand, value]));
}

/** Families whose steps take a `/modifier`: colors (opacity) and font sizes (line height). */
const takesModifier = (family: Family) =>
  family.kind === "color" || family.property === "font-size";

/** `rest` without a top-level `/modifier`, and the modifier. */
function splitModifier(rest: string): { rest: string; modifier: string | null } {
  let depth = 0;
  for (let i = rest.length - 1; i >= 0; i--) {
    const c = rest[i];
    if (c === "]" || c === ")") depth += 1;
    else if (c === "[" || c === "(") depth -= 1;
    else if (c === "/" && depth === 0)
      return { rest: rest.slice(0, i), modifier: rest.slice(i + 1) };
  }
  return { rest, modifier: null };
}

/** The line height of a font size modifier (`text-lg/7` → 28px, `text-sm/[1.4]` → 1.4). */
function lineHeightModifier(modifier: string): string | null {
  const custom = arbitrary(modifier);
  if (custom) return custom.value;
  return LEADING.value(modifier);
}

type Read = { decls: UtilityDeclarations | null } | null;

/**
 * A step of `family`: its declarations, `{ decls: null }` for a step with a value this module
 * does not compute (a color with an opacity modifier), null when `rest` is not one of its steps.
 */
function readFamily(family: Family, whole: string, negative: boolean): Read {
  const { rest, modifier } = takesModifier(family)
    ? splitModifier(whole)
    : { rest: whole, modifier: null };
  const custom = arbitrary(rest);
  let value: string | null;
  if (custom) {
    if (negative || !accepts(family, custom)) return null;
    value = custom.value;
  } else {
    value = family.scale.value(rest);
    if (value === null) return null;
    if (negative) {
      if (!family.negative) return null;
      value = value.startsWith("-") ? value.slice(1) : `-${value}`;
    }
  }
  if (modifier === null) return { decls: declaration(family.property, value) };
  if (family.kind === "color") return { decls: null };
  const lineHeight = lineHeightModifier(modifier);
  return lineHeight === null
    ? { decls: null }
    : { decls: { [family.property]: value, "line-height": lineHeight } };
}

/** Names of a prefix that are other utilities, not steps of its families. */
const FOREIGN: Readonly<Record<string, RegExp>> = {
  text: /^(wrap|nowrap|balance|pretty|ellipsis|clip|shadow(-.*)?)$/,
  bg: /^(cover|contain|auto|center|top|bottom|left|right|(left|right)-(top|bottom)|(top|bottom)-(left|right)|repeat(-.*)?|no-repeat|fixed|local|scroll|(clip|origin|blend|position|size)-.*|(top|bottom|left|right)-.*)$/,
  border: /^(collapse|separate|spacing(-.*)?)$/,
  font: /^(stretch|features|variation|feature-settings)(-.*)?$|^(sans|serif|mono)-/,
  shadow: /^([a-z]+-(50|[1-9]00|950)|black|white|transparent|current|inherit)(\/.*)?$/,
};

/**
 * The family an unknown step of `prefix` belongs to: the theme decides when it defines the
 * name, the shape of the name otherwise (`bg-gradient-*` is an image, `border-3` a width).
 */
function familyOfUnknown(
  prefix: string,
  name: string,
  candidates: readonly Family[],
  theme: TailwindTheme | undefined,
): Family | null {
  if (candidates.length === 0 || FOREIGN[prefix]?.test(name)) return null;
  const bare = splitModifier(name).rest;
  // `shadow-<color>` sets the shadow color, not the shadow.
  if (prefix === "shadow" && theme?.get("color")?.has(bare)) return null;
  const themed = candidates.find(
    (family) => family.namespace !== undefined && theme?.get(family.namespace)?.has(bare),
  );
  if (themed) return themed;
  const byKind = (kind: ValueKind) => candidates.find((family) => family.kind === kind) ?? null;
  if (prefix === "bg")
    return /^(gradient|linear|radial|conic)(-|$)/.test(bare) ? byKind("image") : byKind("color");
  if (prefix === "text") return byKind("color");
  if (prefix.startsWith("border")) return /^\d/.test(bare) ? byKind("length") : byKind("color");
  if (prefix === "font") return byKind("family");
  return candidates[0]!;
}

/**
 * A class base (without variant or priority): the declarations it stands for (null when the
 * value is not known here) and the longhands it sets, which a write of the same longhands
 * replaces. Null for a class that is not a utility of the visual editor's properties.
 */
export function resolveUtility(
  base: string,
  theme?: TailwindTheme,
): { decls: UtilityDeclarations | null; longhands: readonly string[] } | null {
  const ofDecls = (decls: UtilityDeclarations) => ({
    decls,
    longhands: Object.keys(decls).flatMap((property) => [...longhandsOf(property)]),
  });
  const keyword = KEYWORDS[base];
  if (keyword) return ofDecls(keyword);
  const property = /^\[([a-z-]+|--[\w-]+):(.+)\]$/.exec(base);
  if (property) return ofDecls({ [property[1]!]: decodeArbitrary(property[2]!) });
  const negative = base.startsWith("-");
  const name = negative ? base.slice(1) : base;
  const candidates: Family[] = [];
  for (const family of FAMILIES) {
    const ofFamily = { longhands: longhandsOf(family.property) };
    if (name === family.prefix && family.bare !== undefined && !negative) {
      return { decls: declaration(family.property, family.bare), ...ofFamily };
    }
    if (!name.startsWith(`${family.prefix}-`)) continue;
    candidates.push(family);
    const found = readFamily(family, name.slice(family.prefix.length + 1), negative);
    if (found) return { decls: found.decls, ...ofFamily };
  }
  // Not a known step: an unknown name of the longest matching prefix (`bg-brand`, `p-gutter`).
  const longest = Math.max(0, ...candidates.map((family) => family.prefix.length));
  const own = candidates.filter((family) => family.prefix.length === longest);
  const prefix = own[0]?.prefix ?? "";
  const rest = name.slice(prefix.length + 1);
  if (/^[[(]/.test(rest)) return null;
  const family = familyOfUnknown(prefix, rest, own, theme);
  if (!family) return null;
  const themed =
    family.namespace !== undefined && theme?.get(family.namespace)?.has(rest) && !negative
      ? declaration(family.property, `var(--${family.namespace}-${rest})`)
      : null;
  return { decls: themed, longhands: longhandsOf(family.property) };
}

/** The declarations a utility (without variant or priority) stands for, or null if unknown. */
export function declarationsOf(base: string, theme?: TailwindTheme): UtilityDeclarations | null {
  return resolveUtility(base, theme)?.decls ?? null;
}

/* ---------------------------------------------------------------------------------------------
 * Theme.
 */

/** Names defined per `@theme` namespace: `color` → {`brand`, …}. */
export type TailwindTheme = ReadonlyMap<string, ReadonlySet<string>>;

const NAMESPACES = [
  "font-weight",
  "container",
  "tracking",
  "leading",
  "spacing",
  "shadow",
  "radius",
  "color",
  "text",
  "font",
];

/** The names a Tailwind import's CSS defines in its theme variables (`--color-brand: …`). */
export function tailwindTheme(css: string): TailwindTheme {
  const theme = new Map<string, Set<string>>();
  for (const match of css.matchAll(/--([a-z][\w-]*)\s*:/gi)) {
    const variable = match[1]!.toLowerCase();
    const namespace = NAMESPACES.find((ns) => variable.startsWith(`${ns}-`));
    if (!namespace) continue;
    const name = variable.slice(namespace.length + 1);
    if (name === "" || name.includes("--")) continue;
    const names = theme.get(namespace) ?? new Set<string>();
    names.add(name);
    theme.set(namespace, names);
  }
  return theme;
}

/* ---------------------------------------------------------------------------------------------
 * Breakpoints.
 */

/**
 * The class variant of a breakpoint media condition; "" for the default breakpoint (null). A
 * narrower breakpoint takes the arbitrary media variant, which keeps `max-width` inclusive.
 */
export function breakpointVariant(
  condition: { feature: "min-width" | "max-width"; width: number } | null,
): string {
  if (condition === null) return "";
  return condition.feature === "max-width"
    ? `[@media(max-width:${condition.width}px)]`
    : `min-[${condition.width}px]`;
}

/** One spelling per media variant: `max-[390px]` and `[@media_(max-width:_390px)]` alike. */
function canonicalVariant(variant: string): string {
  const range = /^(max|min)-\[(\d*\.?\d+px)\]$/.exec(variant);
  if (range) return `@media(${range[1]}-width:${range[2]})`;
  const media = /^\[(@media.*)\]$/.exec(variant);
  return media ? media[1]!.replace(/[_\s]/g, "").toLowerCase() : variant;
}

/** Two variants select the same breakpoint (both spellings of a media variant are read). */
export function sameVariant(a: string, b: string): boolean {
  return a === b || canonicalVariant(a) === canonicalVariant(b);
}
