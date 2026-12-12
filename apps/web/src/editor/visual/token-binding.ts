import { cssName, effectiveUnits, indexVariables, resolveValue } from "@virta/tokens";
import type { TokenSet, Variable, VariableScope, VariableType, VariableValue } from "@virta/schema";

const VAR = /^var\(\s*(--[\w-]+)\s*(?:,[^]*)?\)$/;
/** A variable as a length: `calc(var(--x) * 1px)` (unitless) or `calc(var(--x))` (see `bindValue`). */
const LENGTH_CALC = /^calc\(\s*(var\([^()]*\))\s*(?:\*\s*1px\s*)?\)$/i;

/**
 * The custom property a value reads: `var(--name)`, `var(--name, fallback)` or one of the length
 * forms `bindValue` writes; null otherwise.
 */
export function varReference(value: string | undefined): string | null {
  const trimmed = (value ?? "").trim();
  const inner = LENGTH_CALC.exec(trimmed)?.[1] ?? trimmed;
  return VAR.exec(inner)?.[1] ?? null;
}

type Units = { index: ReturnType<typeof indexVariables>; units: ReturnType<typeof effectiveUnits> };
const unitsCache = new WeakMap<TokenSet, Units>();

/** The variables of a token set by id and the unit of each number in the generated CSS. */
export function tokenUnits(tokens: TokenSet): Units {
  let cached = unitsCache.get(tokens);
  if (!cached) {
    const index = indexVariables(tokens);
    cached = { index, units: effectiveUnits(index) };
    unitsCache.set(tokens, cached);
  }
  return cached;
}

/**
 * What binding a field to `variable` writes. A length field (`length`) takes a unitless number
 * variable through `calc(var(--x) * 1px)`, since `border-width: var(--x)` with `--x: 2` is not a
 * length; `calc` wraps every variable, so a value list (a shadow) keeps lengths apart from its
 * color. Anything else is `var(--x)`.
 */
export function bindValue(
  tokens: TokenSet,
  variable: Variable,
  { length = false, calc = false }: { length?: boolean; calc?: boolean } = {},
): string {
  const reference = `var(${cssName(variable)})`;
  const unitless =
    length && variable.type === "number" && tokenUnits(tokens).units.get(variable.id) !== "px";
  if (unitless) return `calc(${reference} * 1px)`;
  return calc ? `calc(${reference})` : reference;
}

/** The variable of the token set whose custom property is `property`. */
export function variableByCssName(tokens: TokenSet, property: string): Variable | null {
  for (const collection of Object.values(tokens.collections)) {
    for (const variable of Object.values(collection.variables)) {
      if (cssName(variable) === property) return variable;
    }
  }
  return null;
}

/** What a field shows for a value: the variable name when it reads one, the value otherwise. */
export function tokenLabel(tokens: TokenSet, value: string): string {
  const property = varReference(value);
  if (property === null) return value;
  return variableByCssName(tokens, property)?.name ?? property;
}

/** The variable type a property scope takes. */
export function scopeType(scope: VariableScope): VariableType {
  if (scope === "fill" || scope === "stroke" || scope === "text") return "color";
  return scope === "font-family" ? "string" : "number";
}

/**
 * The variables a field bound to `scope` can take: of `type` (the scope's own by default; an
 * effect takes colors and numbers), scoped to it or to
 * everything (no scopes), grouped by collection, sorted by name.
 */
export function candidateVariables(
  tokens: TokenSet,
  scope: VariableScope,
  query = "",
  type: VariableType = scopeType(scope),
): { collection: string; variables: Variable[] }[] {
  const needle = query.trim().toLowerCase();
  const groups: { collection: string; variables: Variable[] }[] = [];
  for (const collection of Object.values(tokens.collections)) {
    const variables = Object.values(collection.variables)
      .filter(
        (variable) =>
          variable.type === type &&
          (!variable.scopes || variable.scopes.length === 0 || variable.scopes.includes(scope)) &&
          (needle === "" || variable.name.toLowerCase().includes(needle)),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
    if (variables.length > 0) groups.push({ collection: collection.name, variables });
  }
  return groups;
}

/**
 * What a bound value becomes when detached: the variable's value in its default modes, as a
 * literal. A number is in pixels when the field takes a length (`length`) or the variable is in
 * pixels, the number alone otherwise; null when the reference names no variable of the set or
 * does not resolve.
 */
export function detachedValue(
  tokens: TokenSet,
  value: string | undefined,
  length = false,
): string | null {
  const property = varReference(value);
  const variable = property === null ? null : variableByCssName(tokens, property);
  if (!variable) return null;
  const { index, units } = tokenUnits(tokens);
  const resolved = resolveValue(index, variable.id);
  if (resolved === undefined) return null;
  if (typeof resolved === "number") {
    return length || units.get(variable.id) === "px" ? `${resolved}px` : String(resolved);
  }
  return String(resolved);
}

/**
 * How a variable's value reads in a field: a number with the unit it has there (`px` in a length
 * field, where a unitless number is converted, else its own unit); colors and strings as they are.
 */
export function shownValue(
  tokens: TokenSet,
  variable: Variable,
  value: VariableValue | undefined,
  length = false,
): string {
  if (value === undefined) return "";
  if (typeof value !== "number") return String(value);
  return length || tokenUnits(tokens).units.get(variable.id) === "px"
    ? `${value}px`
    : String(value);
}
