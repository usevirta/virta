/*
 * Size (04 · Visual editor, Dimensions panel): width and height modes mapped to CSS.
 * fixed → a length; hug → `fit-content`; fill → `flex: 1` when the parent lays its children out
 * along that axis (flex row for width, flex column for height), `100%` otherwise; auto → nothing
 * declared.
 */

export type SizeDim = "width" | "height";
export type SizeMode = "auto" | "fixed" | "hug" | "fill";
export type ParentLayout = { display: string; flexDirection: string } | null;
export type SizeDecls = Record<string, string | null>;

/** `flex` values that mean "take the free space" (what fill writes, and its usual spellings). */
const FLEX_FILL: ReadonlySet<string> = new Set(["1", "1 1 0", "1 1 0%", "1 1 0px"]);

/** The parent is a flex container whose main axis is `dim`: fill grows along it. */
export function fillsByFlex(dim: SizeDim, parent: ParentLayout): boolean {
  if (!parent?.display.includes("flex")) return false;
  const column = parent.flexDirection.startsWith("column");
  return dim === "width" ? !column : column;
}

export function readSizeMode(
  dim: SizeDim,
  declared: Readonly<Record<string, string>>,
  parent: ParentLayout,
): SizeMode {
  const value = declared[dim]?.trim();
  if (value === "fit-content") return "hug";
  if (value === "100%") return "fill";
  if (value) return "fixed";
  const flex = declared.flex?.trim();
  if (flex !== undefined && FLEX_FILL.has(flex) && fillsByFlex(dim, parent)) return "fill";
  return "auto";
}

/**
 * The declarations for choosing `mode`. `rendered` is the element's current size in pixels,
 * which fixed starts from. Leaving a fill done with `flex: 1` removes it.
 */
export function sizeModeDecls(
  dim: SizeDim,
  mode: SizeMode,
  declared: Readonly<Record<string, string>>,
  parent: ParentLayout,
  rendered: number,
): SizeDecls {
  const byFlex = fillsByFlex(dim, parent);
  const leave: SizeDecls =
    readSizeMode(dim, declared, parent) === "fill" && byFlex && declared.flex ? { flex: null } : {};
  switch (mode) {
    case "auto":
      return { ...leave, [dim]: null };
    case "fixed":
      return { ...leave, [dim]: `${Math.max(0, Math.round(rendered))}px` };
    case "hug":
      return { ...leave, [dim]: "fit-content" };
    case "fill":
      return byFlex ? { flex: "1", [dim]: null } : { [dim]: "100%" };
  }
}

/** A size typed in the field: a fixed size (the flex fill, if any, goes). */
export function fixedSizeDecls(
  dim: SizeDim,
  value: string | null,
  declared: Readonly<Record<string, string>>,
  parent: ParentLayout,
): SizeDecls {
  const fill = readSizeMode(dim, declared, parent) === "fill" && fillsByFlex(dim, parent);
  return fill && declared.flex ? { flex: null, [dim]: value } : { [dim]: value };
}
