import { validateDeclaration } from "../managed-css";
import { longhandsOf, parseClass, resolveUtility, sameVariant, utilityFor } from "./map";
import type { TailwindTheme } from "./map";

/*
 * Utility class edits for the visual editor's Tailwind mode (M2-12): a panel edit for one
 * breakpoint becomes classes on the element instead of managed CSS. Utilities of other variants,
 * classes that are not utilities and the managed `virta-*` classes are kept as written.
 */

const split = (value: string) => value.split(/\s+/).filter((name) => name !== "");

type Utility = {
  important: boolean;
  decls: Readonly<Record<string, string>> | null;
  longhands: readonly string[];
};

/** A class of `variant` that sets properties of the visual editor, or null. */
function utilityAt(name: string, variant: string, theme?: TailwindTheme): Utility | null {
  if (name.startsWith("virta-")) return null;
  const parsed = parseClass(name);
  if (!sameVariant(parsed.variant, variant)) return null;
  const resolved = resolveUtility(parsed.base, theme);
  if (!resolved || resolved.longhands.length === 0) return null;
  return { important: parsed.important, ...resolved };
}

const tokens = (value: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const c of value.trim()) {
    if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
    if (/\s/.test(c) && depth === 0) {
      if (current !== "") out.push(current);
      current = "";
    } else current += c;
  }
  if (current !== "") out.push(current);
  return out;
};

/** Values per side of a 1-4 value box shorthand, in its longhands' order (top right bottom left). */
function boxValues(value: string): string[] | null {
  const [a, b = a, c = a, d = b] = tokens(value);
  return a === undefined || tokens(value).length > 4 ? null : [a, b!, c!, d!];
}

/** A declaration as its longhands with their values, or null when it cannot be split here. */
export function expandDeclaration(property: string, value: string): Record<string, string> | null {
  const longhands = longhandsOf(property);
  if (longhands.length === 1 && longhands[0] === property) return { [property]: value };
  let values: string[] | null = null;
  if (/^(padding|margin|border-width|border-color|border-style)$/.test(property)) {
    values = boxValues(value);
  } else if (property === "border-radius" && !value.includes("/")) {
    // Corners: top-left, top-right, bottom-right, bottom-left.
    values = boxValues(value);
  } else if (property === "gap") {
    const [row, column = row] = tokens(value);
    values = row === undefined || tokens(value).length > 2 ? null : [row, column!];
  } else if (/-(inline|block)$/.test(property) && tokens(value).length === 1) {
    values = [value, value];
  }
  if (!values || values.length !== longhands.length) return null;
  return Object.fromEntries(longhands.map((longhand, i) => [longhand, values[i]!]));
}

/**
 * The class attribute after writing `decls` at `variant` ("" for the default breakpoint, as
 * `breakpointVariant` gives it). A value replaces every utility of that variant it covers
 * (`p-2` → `p-4`, `padding` also replaces `pt-*`, `bg-brand/50` is a background color too), in
 * the place of the first one; a utility it covers in part is split into the sides it keeps
 * (`px-4` + `padding-left` → `pr-4 pl-2`), leaving out the sides another class sets (`p-4 pt-0`
 * keeps `pt-0`, not a `pt-4` that would win over it); `null` removes them; a value ending with `!important`
 * gets the `!` priority. Throws `ManagedCssError` (`invalid-property`, `invalid-value`) for a
 * declaration the managed sheet would refuse too.
 */
export function applyTailwindDeclarations(
  classAttr: string,
  decls: Readonly<Record<string, string | null>>,
  variant: string,
  theme?: TailwindTheme,
): string {
  const prefix = variant === "" ? "" : `${variant}:`;
  const classFor = (property: string, value: string, important: boolean) =>
    `${prefix}${utilityFor(property, value)}${important ? "!" : ""}`;
  let classes = split(classAttr);
  for (const [property, raw] of Object.entries(decls)) {
    const written =
      raw === null
        ? { prop: validateDeclaration(property, "initial").prop, value: null, important: false }
        : validateDeclaration(property, raw);
    const covered = new Set(longhandsOf(written.prop));
    let at = -1;
    const kept: string[] = [];
    const utilities = classes.map((name) => utilityAt(name, variant, theme));
    // Longhands the classes that stay set (not wholly covered by this write), per class.
    const staying = utilities.map((utility) =>
      utility && !utility.longhands.every((longhand) => covered.has(longhand))
        ? utility.longhands
        : [],
    );
    /** Another class that stays already sets `longhand`: it wins over a split side. */
    const setElsewhere = (longhand: string, self: number) =>
      staying.some((longhands, i) => i !== self && longhands.includes(longhand));
    for (const [index, name] of classes.entries()) {
      const utility = utilities[index];
      const overlap = utility?.longhands.filter((longhand) => covered.has(longhand)) ?? [];
      if (!utility || overlap.length === 0) {
        kept.push(name);
        continue;
      }
      if (at < 0) at = kept.length;
      if (overlap.length === utility.longhands.length) continue;
      // Partly covered: a value keeps the other sides as their own classes; a removal, or a
      // class that cannot be split, keeps the class as it is.
      const sides = Object.entries(utility.decls ?? {}).map(([prop, value]) =>
        expandDeclaration(prop, value),
      );
      if (written.value === null || !utility.decls || sides.some((side) => side === null)) {
        kept.push(name);
        if (at === kept.length - 1) at = kept.length;
        continue;
      }
      for (const side of sides) {
        for (const [longhand, value] of Object.entries(side!)) {
          if (covered.has(longhand) || setElsewhere(longhand, index)) continue;
          kept.push(classFor(longhand, value, utility.important));
        }
      }
    }
    classes = kept;
    if (written.value === null) continue;
    const name = classFor(written.prop, written.value, written.important);
    if (at < 0) classes.push(name);
    else classes.splice(at, 0, name);
  }
  return classes.join(" ");
}

/**
 * The declarations the utility classes of `variant` stand for, in class order (a later class
 * wins), with `!important` on values of `!` utilities. Unknown classes are skipped.
 */
export function readTailwindDeclarations(
  classAttr: string,
  variant: string,
  theme?: TailwindTheme,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of split(classAttr)) {
    const utility = utilityAt(name, variant, theme);
    if (!utility?.decls) continue;
    for (const [property, value] of Object.entries(utility.decls)) {
      result[property] = utility.important ? `${value} !important` : value;
    }
  }
  return result;
}
