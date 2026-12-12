import { cssName } from "./names";
import { normalizeTokenSet } from "./normalize";
import { effectiveValue, indexVariables, isAlias, resolveValue } from "./values";
import type { Collection, TokenSet, VarId } from "@virta/schema";

/**
 * The token set a linked library publishes (08 · Interoperability, M5-14): its stored tokens
 * normalized, with hidden alias targets resolved before hidden variables are omitted.
 */
export function publishedTokenSet(raw: unknown): TokenSet {
  const { tokens } = normalizeTokenSet(raw);
  const index = indexVariables(tokens);
  const collections: Record<string, Collection> = {};
  for (const [id, collection] of Object.entries(tokens.collections)) {
    const variables: Collection["variables"] = {};
    for (const variable of Object.values(collection.variables)) {
      if (variable.hiddenFromPublishing) continue;
      const values = { ...variable.values };
      for (const mode of collection.modes) {
        const value = effectiveValue(collection, variable, mode.id);
        if (!isAlias(value) || !index.get(value.alias)?.variable.hiddenFromPublishing) continue;
        const literal = resolveValue(index, value.alias, { [collection.id]: mode.id });
        if (literal !== undefined) values[mode.id] = literal;
      }
      variables[variable.id] = { ...variable, values };
    }
    collections[id] = { ...collection, variables };
  }
  return { ...tokens, collections };
}

/**
 * The project's token set with the published tokens of its linked libraries (`publishedTokenSet`)
 * added, so the project's CSS defines their variables and its variables can alias them
 * (`var(--library-variable)`). The project's own collections, variables and styles win over a
 * library entry with the same id or variable CSS name, and the first library wins over the next ones.
 */
export function mergeTokenSets(project: TokenSet, libraries: readonly TokenSet[]): TokenSet {
  if (libraries.length === 0) return project;
  const taken = new Set<VarId>();
  const takenNames = new Set<string>();
  for (const collection of Object.values(project.collections)) {
    for (const variable of Object.values(collection.variables)) {
      taken.add(variable.id);
      takenNames.add(cssName(variable));
    }
  }
  const merged: TokenSet = {
    collections: {},
    textStyles: {},
    effectStyles: {},
    gridStyles: {},
  };
  for (const library of libraries) {
    for (const collection of Object.values(library.collections)) {
      if (collection.id in project.collections || collection.id in merged.collections) continue;
      const variables: Collection["variables"] = {};
      for (const variable of Object.values(collection.variables)) {
        const name = cssName(variable);
        if (taken.has(variable.id) || takenNames.has(name)) continue;
        takenNames.add(name);
        taken.add(variable.id);
        variables[variable.id] = variable;
      }
      merged.collections[collection.id] = { ...collection, variables };
    }
    for (const style of Object.values(library.textStyles)) {
      if (!(style.id in project.textStyles)) merged.textStyles[style.id] ??= style;
    }
    for (const style of Object.values(library.effectStyles)) {
      if (!(style.id in project.effectStyles)) merged.effectStyles[style.id] ??= style;
    }
    for (const style of Object.values(library.gridStyles)) {
      if (!(style.id in project.gridStyles)) merged.gridStyles[style.id] ??= style;
    }
  }
  return {
    collections: { ...merged.collections, ...project.collections },
    textStyles: { ...merged.textStyles, ...project.textStyles },
    effectStyles: { ...merged.effectStyles, ...project.effectStyles },
    gridStyles: { ...merged.gridStyles, ...project.gridStyles },
  };
}
