import { cssName } from "./names";
import { cyclicVariables, normalizeTokenSet } from "./normalize";
import {
  analyzeAliases,
  effectiveUnits,
  indexVariables,
  resolveValue,
  type TokenIssue,
  type UnitOverrides,
} from "./values";
import type { Variable, VariableScope, VariableValue, VarId } from "@virta/schema";

/** Tailwind v4 theme namespaces the mapping can emit (`--color-*`, `--spacing-*`, ...). */
export type ThemeNamespace =
  "color" | "spacing" | "radius" | "font" | "font-weight" | "text" | "breakpoint" | "shadow";

export type TailwindSkipReason =
  /** No scope or name prefix selects a theme namespace for the variable. */
  | "no_namespace"
  /** The variable type cannot be a theme value (boolean) or does not fit the namespace. */
  | "unsupported_type"
  /** The name leaves nothing to build a theme key from (`color` alone). */
  | "invalid_name"
  /** Another variable already owns the theme key (the first one in name order wins). */
  | "duplicate_key"
  /** Alias cycle or missing alias target: the token CSS does not define the property. */
  | "broken_alias"
  /** A breakpoint whose default-mode value is not a positive number. */
  | "unresolved_breakpoint"
  /** Dimension without a unit whose theme key equals its property name, so it cannot be converted. */
  | "unitless_dimension";

export type TailwindSkip = { variable: VarId; reason: TailwindSkipReason };

export type TailwindOptions = {
  /** Per-variable unit override, the same one given to `generateTokenCss`. */
  units?: UnitOverrides;
};

export type TailwindResult = {
  /** `@theme` blocks, empty when no variable maps to a namespace. */
  css: string;
  /** Variables left out of the theme, with the reason. */
  skipped: TailwindSkip[];
  /** Problems of the token set itself (see `normalizeTokenSet`). */
  issues: TokenIssue[];
};

/** Leading name segments that select a namespace when a variable has no scope for it. */
const NAME_PREFIXES: ReadonlyArray<readonly [ThemeNamespace, readonly string[]]> = [
  ["color", ["color", "colors"]],
  ["spacing", ["spacing", "space"]],
  ["radius", ["radius", "rounded"]],
  ["font-weight", ["font-weight", "fontweight"]],
  ["text", ["text", "font-size", "fontsize"]],
  ["font", ["font", "font-family", "fontfamily"]],
  ["breakpoint", ["breakpoint", "breakpoints", "screen", "screens"]],
];

/** Namespaces whose values are lengths: a unitless token needs a `px` conversion. */
const LENGTH_NAMESPACES: ReadonlySet<ThemeNamespace> = new Set([
  "spacing",
  "radius",
  "text",
  "breakpoint",
]);

const COLOR_SCOPES: readonly VariableScope[] = ["fill", "stroke", "text"];

function prefixOf(segment: string): ThemeNamespace | undefined {
  const lower = segment.toLowerCase();
  return NAME_PREFIXES.find(([, names]) => names.includes(lower))?.[0];
}

function namespaceByScope(variable: Variable): ThemeNamespace | undefined {
  const scopes = variable.scopes ?? [];
  if (variable.type === "color") {
    return scopes.length === 0 || scopes.some((s) => COLOR_SCOPES.includes(s))
      ? "color"
      : undefined;
  }
  if (variable.type === "string") return scopes.includes("font-family") ? "font" : undefined;
  if (variable.type === "number") {
    if (scopes.includes("radius")) return "radius";
    if (scopes.some((s) => s === "spacing" || s === "gap" || s === "size")) return "spacing";
    if (scopes.includes("font-weight")) return "font-weight";
  }
  return undefined;
}

/** Namespace of a variable: the first segment of its name when it names one that fits the type, otherwise its scopes. */
function namespaceOf(variable: Variable): ThemeNamespace | undefined {
  const prefix = prefixOf(variable.name.split("/")[0] ?? "");
  return prefix && fits(variable, prefix) ? prefix : namespaceByScope(variable);
}

function fits(variable: Variable, namespace: ThemeNamespace): boolean {
  switch (namespace) {
    case "color":
      return variable.type === "color";
    case "font":
      return variable.type === "string";
    default:
      return variable.type === "number";
  }
}

/** Slug of the name without the segment that selected the namespace (`color/brand/primary` gives `brand-primary`). */
function themeSuffix(variable: Variable, namespace: ThemeNamespace): string {
  const segments = variable.name
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  const first = segments[0];
  const rest = first !== undefined && prefixOf(first) === namespace ? segments.slice(1) : segments;
  return rest
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

type Entry = { key: string; value: string; reference: boolean; literal: boolean };

/**
 * Tailwind v4 `@theme` mapping of the variables of a token set, so utilities use the tokens.
 *
 * Namespace: the first segment of the name when it names one that fits the variable type
 * (`color/`, `spacing/`, `radius/`, `font/`, `font-weight/`, `text/`, `breakpoint/`),
 * otherwise the scopes (color: fill/stroke/text or no scope; number: radius, spacing/gap/size,
 * font-weight; string: font-family). The theme key is `--<namespace>-<name without that segment>`, and
 * the value always references the token custom property (`var(--color-brand-primary)`), so
 * aliases and modes keep working through the token CSS.
 *
 * Two blocks are emitted. A key identical to the token property name (the usual case, since
 * `color/brand/primary` generates `--color-brand-primary`) would reference itself, so it goes in
 * `@theme reference`: Tailwind generates the utilities from the key without emitting the
 * property, and the property comes from the token CSS. Every other key goes in `@theme inline`,
 * where utilities use the referenced token property directly. Lengths whose token is unitless
 * (no dimensional scope) are converted with `calc(var(--token) * 1px)`.
 *
 * Breakpoints are desktop-first (overrides use `max-width`): `--breakpoint-*` values feed
 * Tailwind's `max-*` variants, which Tailwind drops when the value contains `var()`. So they are
 * emitted as literal lengths (default mode, aliases followed) in a plain `@theme` block.
 * String tokens named `shadow/` are not mapped (the token CSS quotes strings, so they are not
 * valid shadow values) and are reported as `no_namespace`. Variables with no namespace, boolean variables, broken aliases and
 * duplicate keys are skipped and reported in `skipped`.
 */
export function generateTailwindTheme(
  input: unknown,
  options: TailwindOptions = {},
): TailwindResult {
  const { tokens, issues } = normalizeTokenSet(input);
  const index = indexVariables(tokens);
  const { broken } = analyzeAliases(index, cyclicVariables(issues));
  const units = effectiveUnits(index, options.units);
  const skipped: TailwindSkip[] = [];
  const keys = new Map<string, Entry>();
  const resolvedCache = new Map<VarId, VariableValue | undefined>();

  const variables = [...index.values()]
    .map((entry) => entry.variable)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  for (const variable of variables) {
    const skip = (reason: TailwindSkipReason) => skipped.push({ variable: variable.id, reason });
    if (variable.type === "boolean") {
      skip("unsupported_type");
      continue;
    }
    const namespace = namespaceOf(variable);
    if (!namespace) {
      skip("no_namespace");
      continue;
    }
    if (!fits(variable, namespace)) {
      skip("unsupported_type");
      continue;
    }
    if (broken.has(variable.id)) {
      skip("broken_alias");
      continue;
    }
    const suffix = themeSuffix(variable, namespace);
    if (suffix === "" && namespace !== "spacing") {
      skip("invalid_name");
      continue;
    }
    const key = suffix === "" ? "--spacing" : `--${namespace}-${suffix}`;
    if (namespace === "breakpoint") {
      const resolved = resolveValue(index, variable.id, {}, resolvedCache);
      if (typeof resolved !== "number" || !Number.isFinite(resolved) || resolved <= 0) {
        skip("unresolved_breakpoint");
      } else if (keys.has(key)) {
        skip("duplicate_key");
      } else {
        keys.set(key, { key, value: `${resolved}px`, reference: false, literal: true });
      }
      continue;
    }
    const property = cssName(variable);
    const reference = key === property;
    const unitless = LENGTH_NAMESPACES.has(namespace) && units.get(variable.id) === "";
    if (unitless && reference) {
      skip("unitless_dimension");
      continue;
    }
    if (keys.has(key)) {
      skip("duplicate_key");
      continue;
    }
    const base = `var(${property})`;
    keys.set(key, {
      key,
      value: unitless ? `calc(${base} * 1px)` : base,
      reference,
      literal: false,
    });
  }

  const blocks: string[] = [];
  for (const [header, pick] of [
    ["@theme reference", (e: Entry) => e.reference],
    ["@theme inline", (e: Entry) => !e.reference && !e.literal],
    ["@theme", (e: Entry) => e.literal],
  ] as const) {
    const lines = [...keys.values()]
      .filter(pick)
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((entry) => `  ${entry.key}: ${entry.value};`);
    if (lines.length > 0) blocks.push(`${header} {\n${lines.join("\n")}\n}`);
  }
  return { css: blocks.length > 0 ? `${blocks.join("\n")}\n` : "", skipped, issues };
}
