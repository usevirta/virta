import {
  newId,
  type Collection,
  type ModeId,
  type TokenSet,
  type Variable,
  type VariableScope,
  type VariableType,
  type VariableValue,
  type VarId,
} from "@virta/schema";

export type VarSpec = {
  name: string;
  type: VariableType;
  /** One value (or alias to a variable id) per mode name. */
  values: Record<string, VariableValue | { alias: VarId }>;
  scopes?: VariableScope[];
  cssName?: string;
  id?: VarId;
};

export function emptyTokenSet(): TokenSet {
  return { collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} };
}

/** Builds a collection whose first mode is the default; `values` are keyed by mode name. */
export function buildCollection(
  name: string,
  modeNames: string[],
  vars: VarSpec[],
): { collection: Collection; modes: Record<string, ModeId>; vars: Record<string, VarId> } {
  const modes: Record<string, ModeId> = {};
  const list = modeNames.map((modeName) => {
    const id = newId<"ModeId">();
    modes[modeName] = id;
    return { id, name: modeName };
  });
  const ids: Record<string, VarId> = {};
  const variables: Record<string, Variable> = {};
  for (const spec of vars) {
    const id = spec.id ?? newId<"VarId">();
    ids[spec.name] = id;
    const values: Variable["values"] = {};
    for (const [modeName, value] of Object.entries(spec.values)) {
      const modeId = modes[modeName];
      if (modeId) values[modeId] = value;
    }
    variables[id] = {
      id,
      name: spec.name,
      type: spec.type,
      values,
      ...(spec.scopes ? { scopes: spec.scopes } : {}),
      ...(spec.cssName ? { cssName: spec.cssName } : {}),
    };
  }
  const first = list[0];
  if (!first) throw new Error("a collection needs a mode");
  const collection: Collection = {
    id: newId<"CollectionId">(),
    name,
    modes: list,
    defaultModeId: first.id,
    variables,
  };
  return { collection, modes, vars: ids };
}

export function tokenSetOf(...collections: Collection[]): TokenSet {
  const set = emptyTokenSet();
  for (const collection of collections) set.collections[collection.id] = collection;
  return set;
}
