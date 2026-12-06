import {
  isSafeColor,
  isSafeFontFamily,
  isSafeLineHeight,
  resolveValue,
  slugify,
  type VariableEntry,
} from "@virta/tokens";
import type {
  Bindable,
  Effect,
  EffectStyle,
  GridStyle,
  TextStyle,
  VarId,
  VariableScope,
  VariableType,
} from "@virta/schema";

export type StyleIndex = ReadonlyMap<VarId, VariableEntry>;

/** Variable types and scopes each bindable style field accepts (mirrors the checks of the ops). */
export type Binding = {
  types: readonly VariableType[];
  scopes: readonly VariableScope[];
};

export const TEXT_BINDINGS = {
  fontFamily: { types: ["string"], scopes: ["font-family"] },
  fontWeight: { types: ["number"], scopes: ["font-weight"] },
  fontSize: { types: ["number"], scopes: ["size"] },
  lineHeight: { types: ["number", "string"], scopes: ["size"] },
  letterSpacing: { types: ["number"], scopes: ["spacing", "size"] },
} as const satisfies Record<string, Binding>;

export const EFFECT_COLOR_BINDING: Binding = { types: ["color"], scopes: ["fill", "effect"] };

export const GRID_BINDINGS = {
  gutter: { types: ["number"], scopes: ["gap", "spacing"] },
  margin: { types: ["number"], scopes: ["spacing", "gap"] },
} as const satisfies Record<string, Binding>;

export const TEXT_TRANSFORMS = ["none", "uppercase", "lowercase", "capitalize"] as const;
export const EFFECT_TYPES = [
  "drop-shadow",
  "inner-shadow",
  "layer-blur",
  "background-blur",
] as const;
export type EffectType = (typeof EFFECT_TYPES)[number];

/** Keys of the `tokens:errors` catalog shown for a field that does not parse. */
export const INVALID = {
  number: "invalidNumber",
  color: "invalidColor",
  value: "invalidValue",
} as const;

export const GRID_FIELDS = {
  columns: "columns",
  gutter: "gutter",
  margin: "margin",
  maxWidth: "maxWidth",
} as const;

/** A parsed text field: the value, or `undefined` when the text is not valid. */
export type Parser = (text: string) => string | number | undefined;

export function parseNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

export const parseFontFamily: Parser = (text) =>
  isSafeFontFamily(text.trim()) ? text.trim() : undefined;

export const parseColor: Parser = (text) => (isSafeColor(text.trim()) ? text.trim() : undefined);

/** A number is a length in px; anything else must be a valid CSS line height such as `1.4`. */
export const parseLineHeight: Parser = (text) => {
  const number = parseNumber(text);
  if (number !== undefined) return number;
  return isSafeLineHeight(text.trim()) ? text.trim() : undefined;
};

/** The literal a bound field resolves to (default modes), or `fallback` when it cannot. */
export function resolved<T extends string | number>(
  index: StyleIndex,
  value: Bindable<T>,
  fallback: T,
): T {
  if (typeof value !== "object") return value;
  const literal = resolveValue(index, value.var);
  return typeof literal === typeof fallback ? (literal as T) : fallback;
}

export function textPreviewCss(style: TextStyle, index: StyleIndex): Record<string, string> {
  const lineHeight = resolved<string | number>(index, style.lineHeight, "normal");
  return {
    fontFamily: resolved(index, style.fontFamily, "sans-serif"),
    fontWeight: String(resolved(index, style.fontWeight, 400)),
    fontSize: `${Math.min(resolved(index, style.fontSize, 16), 34)}px`,
    lineHeight: typeof lineHeight === "number" ? `${lineHeight}px` : lineHeight,
    letterSpacing: `${resolved(index, style.letterSpacing, 0)}px`,
    textTransform: style.textTransform ?? "none",
  };
}

export type EffectPreview = {
  boxShadow?: string;
  filter?: string;
  backdropFilter?: string;
};

export function effectPreviewCss(style: EffectStyle, index: StyleIndex): EffectPreview {
  const shadows: string[] = [];
  const filters: string[] = [];
  const backdrops: string[] = [];
  for (const effect of style.effects) {
    if ("radius" in effect) {
      (effect.type === "layer-blur" ? filters : backdrops).push(`blur(${effect.radius}px)`);
    } else {
      const color = resolved(index, effect.color, "#00000040");
      const inset = effect.type === "inner-shadow" ? "inset " : "";
      shadows.push(
        `${inset}${effect.x}px ${effect.y}px ${effect.blur}px ${effect.spread}px ${color}`,
      );
    }
  }
  return {
    boxShadow: shadows.length > 0 ? shadows.join(", ") : undefined,
    filter: filters.length > 0 ? filters.join(" ") : undefined,
    backdropFilter: backdrops.length > 0 ? backdrops.join(" ") : undefined,
  };
}

/** Grid values in px with every variable resolved, for the overlay thumbnail. */
export function gridPreview(style: GridStyle, index: StyleIndex) {
  return {
    columns: style.columns,
    gutter: resolved(index, style.gutter, 0),
    margin: resolved(index, style.margin, 0),
    maxWidth: style.maxWidth,
  };
}

export function defaultEffect(type: EffectType): Effect {
  if (type === "layer-blur" || type === "background-blur") return { type, radius: 8 };
  return { type, x: 0, y: 4, blur: 12, spread: 0, color: "#00000040" };
}

/** Effects with the one at `from` moved to `to`; the same list when the move is out of range. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from === to || to < 0 || to >= next.length || from < 0 || from >= next.length) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/** Next free `base`, `base-2`, ... style name, comparing slugs like the ops do. */
export function freshStyleName(base: string, names: readonly string[]): string {
  const taken = new Set(names.map((name) => slugify(name)));
  let candidate = base;
  for (let n = 2; taken.has(slugify(candidate)); n += 1) candidate = `${base}-${n}`;
  return candidate;
}

export function sortedStyles<T extends { name: string }>(styles: Record<string, T>): T[] {
  return Object.values(styles).sort((a, b) => a.name.localeCompare(b.name));
}
