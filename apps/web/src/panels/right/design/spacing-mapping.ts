/*
 * Spacing (04 · Visual editor, Spacing panel): padding and margin, linked (the shorthand) or
 * side by side (the longhands). The on-frame overlay is `canvas/frame/spacing-bands`.
 */
import { fieldToLength, lengthToField, splitImportant, withImportant } from "./layout-mapping";

export type BoxKind = "padding" | "margin";
export type Side = "top" | "right" | "bottom" | "left";
export const SIDES: readonly Side[] = ["top", "right", "bottom", "left"];
export type SpacingDecls = Record<string, string | null>;
export type BoxState = {
  /** The four sides as the fields show them, top, right, bottom, left. */
  sides: readonly [string, string, string, string];
  /** All four sides are the same. */
  linked: boolean;
};

/** The values of a 1 to 4 value box shorthand, top, right, bottom, left (CSS order rules). */
export function expandBox(value: string | undefined): [string, string, string, string] | null {
  // `!important` on the shorthand stays on each side.
  const { value: box, important } = splitImportant(value ?? "");
  const parts = box.split(/\s+(?![^(]*\))/).filter(Boolean);
  if (parts.length === 0 || parts.length > 4) return null;
  const [top, right = top, bottom = top, left = right] = parts as [string, ...string[]];
  const mark = (part: string) => withImportant(part, important);
  return [mark(top), mark(right), mark(bottom), mark(left)];
}

/** A typed value for `kind`: padding cannot be negative, so a negative number becomes 0. */
function boxLength(kind: BoxKind, input: string): string | null {
  const value = fieldToLength(input);
  return kind === "padding" && value !== null && /^-(\d|\.\d)/.test(value) ? "0px" : value;
}

/** Each side as CSS: the declared longhand, else the declared shorthand, else the rendered value. */
function sideValues(
  kind: BoxKind,
  declared: Readonly<Record<string, string>>,
  computed: Readonly<Record<string, string>>,
): string[] {
  const shorthand = expandBox(declared[kind]);
  return SIDES.map(
    (side, index) =>
      declared[`${kind}-${side}`] ?? shorthand?.[index] ?? computed[`${kind}-${side}`] ?? "",
  );
}

export function readBox(
  kind: BoxKind,
  declared: Readonly<Record<string, string>>,
  computed: Readonly<Record<string, string>>,
): BoxState {
  const [top = "", right = "", bottom = "", left = ""] = sideValues(kind, declared, computed).map(
    (value) => lengthToField(splitImportant(value).value),
  );
  return {
    sides: [top, right, bottom, left],
    linked: top === right && top === bottom && top === left,
  };
}

/** Linked: the shorthand, with any longhand removed so it applies to every side. */
export function linkedDecls(kind: BoxKind, input: string): SpacingDecls {
  const decls: SpacingDecls = { [kind]: boxLength(kind, input) };
  for (const side of SIDES) decls[`${kind}-${side}`] = null;
  return decls;
}

/**
 * One side: its longhand. A declared shorthand is spelled out into longhands first, so the
 * other sides keep their values and nothing depends on declaration order.
 */
export function sideDecls(
  kind: BoxKind,
  side: Side,
  input: string,
  declared: Readonly<Record<string, string>>,
  computed: Readonly<Record<string, string>>,
): SpacingDecls {
  const value = boxLength(kind, input);
  if (declared[kind] === undefined) return { [`${kind}-${side}`]: value };
  const current = sideValues(kind, declared, computed);
  const decls: SpacingDecls = { [kind]: null };
  SIDES.forEach((each, index) => {
    decls[`${kind}-${each}`] = each === side ? value : current[index] || null;
  });
  return decls;
}
