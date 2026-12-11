import { cssName } from "@virta/tokens";
import type { TokenSet, Variable, VariableScope, VariableType } from "@virta/schema";

/** The custom property a value reads, `var(--name)` or `var(--name, fallback)`; null otherwise. */
export function varReference(value: string | undefined): string | null {
  const match = /^var\(\s*(--[\w-]+)\s*(?:,[^]*)?\)$/.exec((value ?? "").trim());
  return match?.[1] ?? null;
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
