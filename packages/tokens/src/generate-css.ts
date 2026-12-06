import {
  cssName,
  dataAttributeName,
  MODE_ATTRIBUTE_PREFIX,
  modeAttribute,
  modeSlugs,
} from "./names";
import { cyclicVariables, normalizeTokenSet } from "./normalize";
import {
  analyzeAliases,
  effectiveUnits,
  formatLiteral,
  indexVariables,
  isAlias,
  resolveValue,
  type ModeSelection,
  type TokenIssue,
  type UnitOverrides,
} from "./values";
import type { Collection, TokenSet, Variable, VariableValue, VarId } from "@virta/schema";

export type GenerateOptions = {
  /** Per-variable unit override (`px` or unitless), keyed by variable id. */
  units?: UnitOverrides;
};

export type CssResult = {
  css: string;
  /** Problems found while generating; affected variables are left out of the CSS. */
  issues: TokenIssue[];
};

function sortedCollections(tokenSet: TokenSet): Collection[] {
  return Object.values(tokenSet.collections).sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}

function sortedVariables(collection: Collection): Variable[] {
  return Object.values(collection.variables).sort(
    (a, b) => cssName(a).localeCompare(cssName(b)) || a.id.localeCompare(b.id),
  );
}

/** String and boolean variables whose `<html>` attribute would collide with a `data-mode-*` attribute. */
function hasReservedAttribute(variable: Variable): boolean {
  return (
    (variable.type === "string" || variable.type === "boolean") &&
    dataAttributeName(variable).startsWith(MODE_ATTRIBUTE_PREFIX)
  );
}

/**
 * Generates the variable custom properties of a token set. The default mode of every collection
 * goes under `:root` (plus its own `[data-mode-<collection>="<mode>"]` selector when the collection
 * has several modes), and every other mode gets its own attribute selector. Aliases become `var(--other)`.
 * The token set is normalized first (see `normalizeTokenSet`), so content merged from several
 * peers always generates. Alias cycles and aliases to missing variables are reported in `issues`
 * and never emitted. Number values carry the unit given by `effectiveUnits`; a `px` alias of a
 * unitless variable becomes `calc(var(--other) * 1px)`.
 */
export function generateTokenCss(input: TokenSet, options: GenerateOptions = {}): CssResult {
  const { tokens: tokenSet, issues } = normalizeTokenSet(input);
  const index = indexVariables(tokenSet);
  const aliases = analyzeAliases(index, cyclicVariables(issues));
  const { broken } = aliases;
  issues.push(...aliases.issues);
  const units = effectiveUnits(index, options.units);

  const byName = new Map<string, VarId[]>();
  for (const { variable } of index.values()) {
    const name = cssName(variable);
    byName.set(name, [...(byName.get(name) ?? []), variable.id]);
  }
  for (const [name, variables] of byName) {
    if (variables.length > 1) issues.push({ code: "duplicate_css_name", cssName: name, variables });
  }
  for (const { variable } of index.values()) {
    if (hasReservedAttribute(variable)) {
      issues.push({
        code: "reserved_attribute",
        variable: variable.id,
        attribute: dataAttributeName(variable),
      });
    }
  }

  const blocks: string[] = [];
  for (const collection of sortedCollections(tokenSet)) {
    const multiMode = collection.modes.length > 1;
    const { slugs, duplicates } = modeSlugs(collection);
    if (duplicates.length > 0) {
      issues.push({ code: "duplicate_mode_slug", collection: collection.id, modes: duplicates });
    }
    const ordered = [
      ...collection.modes.filter((mode) => mode.id === collection.defaultModeId),
      ...collection.modes.filter((mode) => mode.id !== collection.defaultModeId),
    ];
    for (const mode of ordered) {
      const isDefault = mode.id === collection.defaultModeId;
      const declarations: string[] = [];
      for (const variable of sortedVariables(collection)) {
        if (broken.has(variable.id)) continue;
        const value = variable.values[mode.id];
        if (value === undefined) continue;
        let text: string | undefined;
        const unit = units.get(variable.id) ?? "";
        if (isAlias(value)) {
          const target = index.get(value.alias);
          const reference = target ? `var(${cssName(target.variable)})` : undefined;
          const scale = unit === "px" && units.get(value.alias) === "";
          text = reference && scale ? `calc(${reference} * 1px)` : reference;
        } else {
          text = formatLiteral(variable, value, unit);
          if (text === undefined) {
            issues.push({ code: "unsafe_value", owner: variable.id, field: mode.id });
          }
        }
        if (text !== undefined) declarations.push(`  ${cssName(variable)}: ${text};`);
      }
      if (declarations.length === 0) continue;
      const attribute = `[${modeAttribute(collection)}="${slugs.get(mode.id) ?? mode.id}"]`;
      let selector: string;
      if (!multiMode) selector = ":root";
      else selector = isDefault ? `:root, ${attribute}` : attribute;
      blocks.push(`${selector} {\n${declarations.join("\n")}\n}`);
    }
  }
  return { css: blocks.length > 0 ? `${blocks.join("\n")}\n` : "", issues };
}

/**
 * Attributes to set on `<html>` of a frame: `data-mode-<collection>` for each forced mode of a
 * multi-mode collection, and `data-<cssName without -->` for every string and boolean variable
 * (so `flag/beta` is `data-flag-beta="true"`), resolved in the selected modes. Variables that
 * are broken (alias cycles), without a value, or whose attribute would start with the reserved
 * `data-mode-` prefix (reported by `generateTokenCss`) are left out.
 */
export function htmlAttributes(input: TokenSet, modes: ModeSelection = {}): Record<string, string> {
  const { tokens: tokenSet, issues } = normalizeTokenSet(input);
  const index = indexVariables(tokenSet);
  const { broken } = analyzeAliases(index, cyclicVariables(issues));
  const attributes: Record<string, string> = {};
  const resolved = new Map<VarId, VariableValue | undefined>();

  for (const collection of sortedCollections(tokenSet)) {
    const forced = modes[collection.id];
    const mode = collection.modes.find((m) => m.id === forced);
    if (collection.modes.length > 1 && mode) {
      attributes[modeAttribute(collection)] = modeSlugs(collection).slugs.get(mode.id) ?? mode.id;
    }
    for (const variable of sortedVariables(collection)) {
      if (variable.type !== "string" && variable.type !== "boolean") continue;
      if (hasReservedAttribute(variable)) continue;
      if (broken.has(variable.id)) continue;
      const value = resolveValue(index, variable.id, modes, resolved);
      if (value === undefined) continue;
      attributes[dataAttributeName(variable)] = String(value);
    }
  }
  return attributes;
}
