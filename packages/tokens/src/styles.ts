import { cssName, slugify } from "./names";
import { cyclicVariables, normalizeTokenSet } from "./normalize";
import {
  analyzeAliases,
  effectiveUnits,
  indexVariables,
  isSafeColor,
  isSafeFontFamily,
  isSafeLineHeight,
  type CssUnit,
  type TokenIssue,
  type UnitOverrides,
  type VariableEntry,
} from "./values";
import type {
  Bindable,
  Effect,
  EffectStyle,
  GridStyle,
  StyleId,
  TextStyle,
  TokenSet,
  VarId,
} from "@virta/schema";

export type GenerateStylesOptions = {
  /** Per-variable unit override, the same one given to `generateTokenCss`. */
  units?: UnitOverrides;
};

/** Data for the visible grid overlay of a frame; lengths are CSS values (`16px`, `var(--space-4)`). */
export type GridOverlay = {
  id: StyleId;
  name: string;
  slug: string;
  className: string;
  columns: number;
  gutter: string;
  margin: string;
  maxWidth?: string;
};

export type StylesResult = {
  css: string;
  grids: GridOverlay[];
  issues: TokenIssue[];
};

type Kind = "length" | "plain";

/** Grammar a raw text field must match to be emitted (see `isSafeColor` and friends). */
type Grammar = (value: string) => boolean;

class Resolver {
  readonly index: ReadonlyMap<VarId, VariableEntry>;
  readonly broken: ReadonlySet<VarId>;
  readonly units: ReadonlyMap<VarId, CssUnit>;
  readonly issues: TokenIssue[];

  constructor(
    tokenSet: TokenSet,
    issues: TokenIssue[],
    cyclic: ReadonlySet<VarId>,
    overrides: UnitOverrides | undefined,
  ) {
    this.issues = issues;
    this.index = indexVariables(tokenSet);
    this.broken = analyzeAliases(this.index, cyclic).broken;
    this.units = effectiveUnits(this.index, overrides);
  }

  /**
   * `var(--x)` of a bound field. Lengths bound to a number variable whose generated value is
   * unitless (its effective unit, which follows alias chains) are scaled to px.
   */
  bound(owner: StyleId, field: string, id: VarId, kind: Kind): string | undefined {
    const entry = this.index.get(id);
    if (!entry) {
      this.issues.push({ code: "missing_variable", owner, field, variable: id });
      return undefined;
    }
    if (this.broken.has(id)) {
      this.issues.push({ code: "broken_alias_dependency", variable: id });
      return undefined;
    }
    const reference = `var(${cssName(entry.variable)})`;
    if (kind === "length" && entry.variable.type === "number") {
      return this.units.get(id) === "px" ? reference : `calc(${reference} * 1px)`;
    }
    return reference;
  }

  number(owner: StyleId, field: string, value: Bindable<number>, kind: Kind): string | undefined {
    if (typeof value === "object") return this.bound(owner, field, value.var, kind);
    if (!Number.isFinite(value)) return this.unsafe(owner, field);
    return kind === "length" ? `${value}px` : String(value);
  }

  text(owner: StyleId, field: string, value: Bindable<string>, safe: Grammar): string | undefined {
    if (typeof value === "object") return this.bound(owner, field, value.var, "plain");
    return safe(value) ? value : this.unsafe(owner, field);
  }

  unsafe(owner: StyleId, field: string): undefined {
    this.issues.push({ code: "unsafe_value", owner, field });
    return undefined;
  }
}

type Property = readonly [name: string, value: string];

function declarations(properties: readonly Property[], indent = "  "): string {
  return properties.map(([name, value]) => `${indent}${name}: ${value};`).join("\n");
}

function bySlug<T extends { id: StyleId; name: string }>(styles: Record<string, T>) {
  return Object.values(styles)
    .map((style) => ({ style, slug: slugify(style.name) || style.id }))
    .sort((a, b) => a.slug.localeCompare(b.slug) || a.style.id.localeCompare(b.style.id));
}

function textStyleProperties(
  r: Resolver,
  style: TextStyle,
): { suffix: string; css: string; value: string }[] {
  const fields: [string, string | undefined, string][] = [
    ["family", r.text(style.id, "fontFamily", style.fontFamily, isSafeFontFamily), "font-family"],
    ["weight", r.number(style.id, "fontWeight", style.fontWeight, "plain"), "font-weight"],
    ["size", r.number(style.id, "fontSize", style.fontSize, "length"), "font-size"],
    [
      "line-height",
      typeof style.lineHeight === "string"
        ? r.text(style.id, "lineHeight", style.lineHeight, isSafeLineHeight)
        : r.number(style.id, "lineHeight", style.lineHeight, "length"),
      "line-height",
    ],
    [
      "letter-spacing",
      r.number(style.id, "letterSpacing", style.letterSpacing, "length"),
      "letter-spacing",
    ],
    ["transform", style.textTransform, "text-transform"],
  ];
  return fields.flatMap(([suffix, value, css]) =>
    value === undefined ? [] : [{ suffix, css, value }],
  );
}

function shadowValue(
  r: Resolver,
  owner: StyleId,
  index: number,
  effect: Effect,
): string | undefined {
  if (effect.type !== "drop-shadow" && effect.type !== "inner-shadow") return undefined;
  const color =
    typeof effect.color === "object"
      ? r.bound(owner, `effects.${index}.color`, effect.color.var, "plain")
      : r.text(owner, `effects.${index}.color`, effect.color, isSafeColor);
  if (color === undefined) return undefined;
  const lengths = [effect.x, effect.y, effect.blur, effect.spread];
  if (!lengths.every(Number.isFinite)) return r.unsafe(owner, `effects.${index}`);
  const geometry = lengths.map((n) => `${n}px`).join(" ");
  return `${effect.type === "inner-shadow" ? "inset " : ""}${geometry} ${color}`;
}

function effectStyleCss(r: Resolver, style: EffectStyle, slug: string) {
  const shadows: string[] = [];
  const filters: string[] = [];
  const backdrops: string[] = [];
  style.effects.forEach((effect, i) => {
    if (effect.type === "layer-blur" || effect.type === "background-blur") {
      if (!Number.isFinite(effect.radius)) {
        r.unsafe(style.id, `effects.${i}`);
        return;
      }
      (effect.type === "layer-blur" ? filters : backdrops).push(`blur(${effect.radius}px)`);
      return;
    }
    const shadow = shadowValue(r, style.id, i, effect);
    if (shadow !== undefined) shadows.push(shadow);
  });
  const custom: Property = [`--fx-${slug}`, shadows.length > 0 ? shadows.join(", ") : "none"];
  const rule: Property[] = [];
  if (shadows.length > 0) rule.push(["box-shadow", `var(--fx-${slug})`]);
  if (filters.length > 0) rule.push(["filter", filters.join(" ")]);
  if (backdrops.length > 0) {
    rule.push(
      ["-webkit-backdrop-filter", backdrops.join(" ")],
      ["backdrop-filter", backdrops.join(" ")],
    );
  }
  return { custom, rule };
}

function gridStyleCss(r: Resolver, style: GridStyle, slug: string) {
  const gutter = r.number(style.id, "gutter", style.gutter, "length");
  const margin = r.number(style.id, "margin", style.margin, "length");
  if (gutter === undefined || margin === undefined) return undefined;
  const maxWidth = style.maxWidth === undefined ? undefined : `${style.maxWidth}px`;
  const custom: Property[] = [
    [`--grid-${slug}-columns`, String(style.columns)],
    [`--grid-${slug}-gutter`, gutter],
    [`--grid-${slug}-margin`, margin],
    ...(maxWidth ? ([[`--grid-${slug}-max-width`, maxWidth]] as Property[]) : []),
  ];
  const rule: Property[] = [
    ["box-sizing", "border-box"],
    ["display", "grid"],
    ["grid-template-columns", `repeat(var(--grid-${slug}-columns), minmax(0, 1fr))`],
    ["column-gap", `var(--grid-${slug}-gutter)`],
    ["padding-inline", `var(--grid-${slug}-margin)`],
    ...(maxWidth
      ? ([
          ["max-width", `var(--grid-${slug}-max-width)`],
          ["margin-inline", "auto"],
        ] as Property[])
      : []),
  ];
  const overlay: GridOverlay = {
    id: style.id,
    name: style.name,
    slug,
    className: `grid-${slug}`,
    columns: style.columns,
    gutter,
    margin,
    ...(maxWidth ? { maxWidth } : {}),
  };
  return { custom, rule, overlay };
}

/**
 * Generates the CSS of text, effect and grid styles.
 * - Text style `<n>`: `--ts-<n>-family|weight|size|line-height|letter-spacing|transform` on `:root` and a `.ts-<n>` class using them.
 * - Effect style `<n>`: `--fx-<n>` (box-shadow list) and `.fx-<n>` (box-shadow, `filter: blur()`, `backdrop-filter: blur()`).
 * - Grid style `<n>`: `--grid-<n>-*` properties and a `.grid-<n>` layout class, plus overlay data for the editor.
 * Names are slugified like variable names. Bound fields emit `var(--variable)`; bound or invalid
 * references are reported in `issues` and their property is left out. The token set is
 * normalized first (see `normalizeTokenSet`); invalid styles are reported and skipped.
 */
export function generateStylesCss(
  input: TokenSet,
  options: GenerateStylesOptions = {},
): StylesResult {
  const { tokens: tokenSet, issues } = normalizeTokenSet(input);
  // Collection issues are reported by generateTokenCss; only invalid styles are reported here.
  const styleIssues = issues.filter(
    (issue) => issue.code === "invalid_entry" && issue.path[0] !== "collections",
  );
  const r = new Resolver(tokenSet, styleIssues, cyclicVariables(issues), options.units);
  const root: Property[] = [];
  const rules: string[] = [];
  const grids: GridOverlay[] = [];

  for (const { style, slug } of bySlug(tokenSet.textStyles)) {
    const props = textStyleProperties(r, style);
    if (props.length === 0) continue;
    for (const p of props) root.push([`--ts-${slug}-${p.suffix}`, p.value]);
    const rule: Property[] = props.map((p) => [p.css, `var(--ts-${slug}-${p.suffix})`]);
    rules.push(`.ts-${slug} {\n${declarations(rule)}\n}`);
  }

  for (const { style, slug } of bySlug(tokenSet.effectStyles)) {
    const { custom, rule } = effectStyleCss(r, style, slug);
    root.push(custom);
    if (rule.length > 0) rules.push(`.fx-${slug} {\n${declarations(rule)}\n}`);
  }

  for (const { style, slug } of bySlug(tokenSet.gridStyles)) {
    const grid = gridStyleCss(r, style, slug);
    if (!grid) continue;
    root.push(...grid.custom);
    rules.push(`.grid-${slug} {\n${declarations(grid.rule)}\n}`);
    grids.push(grid.overlay);
  }

  const blocks = root.length > 0 ? [`:root {\n${declarations(root)}\n}`, ...rules] : rules;
  return { css: blocks.length > 0 ? `${blocks.join("\n")}\n` : "", grids, issues: r.issues };
}
