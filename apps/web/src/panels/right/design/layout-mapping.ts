/*
 * Auto layout (04 · Visual editor, Layout panel): the Figma-like state the panel shows, read from
 * CSS, and the declarations each control writes. Reading prefers what `managedCss` declares at the
 * active breakpoint and falls back to the computed value, so the panel shows what renders.
 */

export type LayoutDisplay = "block" | "flex" | "grid" | "none";
export type LayoutDirection = "row" | "column";
/** Position along an axis of the 3×3 alignment matrix: start, center, end. */
export type AxisPosition = 0 | 1 | 2;

export type LayoutState = {
  display: LayoutDisplay;
  direction: LayoutDirection;
  wrap: boolean;
  /** Main axis distribution: packed (positioned by the matrix) or space-between. */
  spaceBetween: boolean;
  /** Matrix cell: column (x, left to right) and row (y, top to bottom). */
  align: { x: AxisPosition; y: AxisPosition };
  /** Gap as shown in a field: `16` for `16px`, other CSS values as written. */
  gap: string;
  rowGap: string;
  /** Grid tracks as shown: a count for `repeat(n, …)` or equal tracks, otherwise the template. */
  columns: string;
  rows: string;
};

/** CSS values of the layout properties (declared or computed). Missing means unknown. */
export type LayoutValues = Readonly<Record<string, string | undefined>>;

export type LayoutDecls = Record<string, string | null>;

const POSITION: Readonly<Record<string, AxisPosition>> = {
  start: 0,
  "flex-start": 0,
  "self-start": 0,
  left: 0,
  normal: 0,
  stretch: 0,
  baseline: 0,
  center: 1,
  end: 2,
  "flex-end": 2,
  "self-end": 2,
  right: 2,
};
const ALIGN_VALUES = ["flex-start", "center", "flex-end"] as const;

const position = (value: string | undefined): AxisPosition => {
  const keyword = (value ?? "").trim().split(/\s+/).at(-1) ?? "";
  return POSITION[keyword] ?? 0;
};

/** `16px` → `16`; `normal` → `0`; other values as written. */
export function lengthToField(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (trimmed === "" || trimmed === "normal") return trimmed === "" ? "" : "0";
  const px = /^(-?\d+(?:\.\d+)?)px$/.exec(trimmed);
  return px ? String(Number(px[1])) : trimmed;
}

/** A declared value and whether it ends with `!important` (as `managedCss` values may). */
export function splitImportant(value: string): { value: string; important: boolean } {
  const match = /\s*!\s*important\s*$/i.exec(value);
  return match
    ? { value: value.slice(0, match.index).trim(), important: true }
    : { value: value.trim(), important: false };
}

/** Puts `!important` back on a value taken from an important declaration. */
export function withImportant(value: string, important: boolean): string {
  return important ? `${value} !important` : value;
}

/** The declarations with `!important` left out, for display and reading modes. */
export function plainDeclarations(
  declared: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(declared).map(([property, value]) => [property, splitImportant(value).value]),
  );
}

const SIDE = "(top|right|bottom|left)";
const LONGHANDS: readonly [RegExp, (match: RegExpExecArray) => string][] = [
  [new RegExp(`^(padding|margin)-${SIDE}$`), (match) => match[1] ?? ""],
  [/^border-(top|bottom)-(left|right)-radius$/, () => "border-radius"],
  [new RegExp(`^border-${SIDE}-(width|style|color)$`), (match) => `border-${match[2] ?? ""}`],
];

/** The box shorthand a longhand belongs to (`padding-top` → `padding`); null for others. */
export function shorthandOf(property: string): string | null {
  for (const [pattern, shorthand] of LONGHANDS) {
    const match = pattern.exec(property);
    if (match) return shorthand(match);
  }
  return null;
}

/**
 * An edit keeps `!important` where the value it replaces had it: on the property itself, or on
 * its shorthand (a longhand without it would lose to an important shorthand).
 */
export function keepImportant(
  decls: Readonly<Record<string, string | null>>,
  declared: Readonly<Record<string, string>>,
): Record<string, string | null> {
  const important = (property: string) => {
    const value = declared[property];
    return value !== undefined && splitImportant(value).important;
  };
  return Object.fromEntries(
    Object.entries(decls).map(([property, value]) => {
      if (value === null || splitImportant(value).important) return [property, value];
      const shorthand = shorthandOf(property);
      const keep = important(property) || (shorthand !== null && important(shorthand));
      return [property, withImportant(value, keep)];
    }),
  );
}

/** A field entry as CSS: a bare number is pixels, empty removes the declaration. */
export function fieldToLength(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  return /^-?\d+(?:\.\d+)?$/.test(trimmed) ? `${Number(trimmed)}px` : trimmed;
}

/** `repeat(3, …)` or three equal tracks → `3`; `none` → empty; anything else as written. */
export function tracksToField(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  if (trimmed === "" || trimmed === "none") return "";
  const repeat = /^repeat\(\s*(\d+)\s*,/.exec(trimmed);
  if (repeat) return repeat[1]!;
  const tracks = trimmed.split(/\s+(?![^(]*\))/);
  return tracks.every((track) => track === tracks[0]) ? String(tracks.length) : trimmed;
}

/** A track count becomes equal flexible tracks; a template is written as typed. */
export function fieldToTracks(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === "") return null;
  return /^\d+$/.test(trimmed) && Number(trimmed) > 0
    ? `repeat(${Number(trimmed)}, minmax(0, 1fr))`
    : trimmed;
}

export function readLayout(values: LayoutValues): LayoutState {
  const display = values.display ?? "";
  const direction: LayoutDirection = (values["flex-direction"] ?? "").startsWith("column")
    ? "column"
    : "row";
  const justify = values["justify-content"] ?? "";
  // `gap: <row> <column>`: the gap field shows the column gap, Row gap the row one.
  const [gapRow, gapColumn] = (values.gap ?? "").trim().split(/\s+(?![^(]*\))/);
  const main = position(justify);
  const cross = position(values["align-items"]);
  return {
    display: display.includes("flex")
      ? "flex"
      : display.includes("grid")
        ? "grid"
        : display === "none"
          ? "none"
          : "block",
    direction,
    wrap: (values["flex-wrap"] ?? "").startsWith("wrap"),
    spaceBetween: justify === "space-between",
    align:
      direction === "row"
        ? { x: justify === "space-between" ? 1 : main, y: cross }
        : { x: cross, y: justify === "space-between" ? 1 : main },
    gap: lengthToField(gapRow ? (gapColumn ?? gapRow) : values["column-gap"]),
    rowGap: lengthToField(values["row-gap"] ?? (gapRow || undefined)),
    columns: tracksToField(values["grid-template-columns"]),
    rows: tracksToField(values["grid-template-rows"]),
  };
}

/**
 * Choosing a display. Auto layout starts horizontal, as in Figma, unless a direction is already
 * declared: the direction becomes explicit in the code.
 */
export function displayDecls(display: LayoutDisplay, declaredDirection?: string): LayoutDecls {
  if (display !== "flex") return { display };
  return { display, "flex-direction": declaredDirection ?? "row" };
}

export function directionDecls(direction: LayoutDirection): LayoutDecls {
  return { "flex-direction": direction };
}

/** One gap for both axes: the per-axis gaps are reset. */
export function gapDecls(input: string): LayoutDecls {
  return { gap: fieldToLength(input), "row-gap": null, "column-gap": null };
}

/** The gap between rows (wrapped flex lines, grid rows), over the common gap. */
export function rowGapDecls(input: string): LayoutDecls {
  return { "row-gap": fieldToLength(input) };
}

export function wrapDecls(wrap: boolean): LayoutDecls {
  return { "flex-wrap": wrap ? "wrap" : "nowrap" };
}

/** Space-between on, or off: children pack to the start again, as in Figma. */
export function spaceBetweenDecls(spaceBetween: boolean): LayoutDecls {
  return { "justify-content": spaceBetween ? "space-between" : "flex-start" };
}

/**
 * A matrix cell: the main axis goes to `justify-content`, the cross axis to `align-items`. With
 * space-between the main axis stays distributed and only the cross axis moves.
 */
export function alignDecls(
  cell: { x: AxisPosition; y: AxisPosition },
  state: LayoutState,
): LayoutDecls {
  const [main, cross] = state.direction === "row" ? [cell.x, cell.y] : [cell.y, cell.x];
  const decls: LayoutDecls = { "align-items": ALIGN_VALUES[cross] };
  if (!state.spaceBetween) decls["justify-content"] = ALIGN_VALUES[main];
  return decls;
}

export function columnsDecls(input: string): LayoutDecls {
  return { "grid-template-columns": fieldToTracks(input) };
}

export function rowsDecls(input: string): LayoutDecls {
  return { "grid-template-rows": fieldToTracks(input) };
}
