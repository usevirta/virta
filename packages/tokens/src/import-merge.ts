import {
  newId,
  type Collection,
  type CollectionId,
  type ModeId,
  type TokenSet,
  type Variable,
  type VarId,
} from "@virta/schema";
import { collectionSlug, modeSlug, slugify } from "./names";
import {
  analyzeAliases,
  effectiveValue,
  indexVariables,
  isAlias,
  type VariableEntry,
} from "./values";
import type { ImportResult } from "./import-shared";

/** What to do with an imported variable whose name already exists in the target collection. */
export type ConflictPolicy = "skip" | "overwrite";

export type PlanStatus = "added" | "changed" | "unchanged" | "skipped";

export type PlanEntry = {
  collection: string;
  /** Variable name, or undefined for a collection added as a whole. */
  variable?: string;
  status: PlanStatus;
  /** Why an entry was skipped even though `overwrite` was asked: the variable types differ. */
  reason?: "type_mismatch" | "alias_type_mismatch" | "alias_missing" | "alias_cycle";
};

export type ImportPlan = {
  /** Existing token set with the import applied; the input is not modified. */
  tokens: TokenSet;
  /** One entry per imported variable: the preview of additions and changes. */
  entries: PlanEntry[];
  /** Collections the import creates; every other collection of `tokens` already exists. */
  created: CollectionId[];
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Deep equality of two plain JSON values (variable fields). */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Merges imported collections into an existing token set. Collections are matched by name slug,
 * modes by name slug, variables by name; imported modes without a match are added. A matched
 * variable is `unchanged` when nothing differs; otherwise `skip` keeps the existing one and
 * `overwrite` replaces its imported fields (values of the modes the import carries, scopes,
 * description, css name, publishing flag), keeping its id so existing references stay valid.
 * Overwriting a variable with one of another type is skipped. Aliases between imported
 * variables follow the ids chosen here. The returned token set is a copy.
 */
export function planImport(
  existing: TokenSet,
  incoming: TokenSet,
  policy: ConflictPolicy,
): ImportPlan {
  const tokens: TokenSet = clone(existing);
  const entries: PlanEntry[] = [];
  const varMap = new Map<VarId, VarId>();
  const added: Collection[] = [];
  /** Variables the import wrote, with their preview entry. */
  const touched = new Map<VarId, PlanEntry>();
  const touch = (id: VarId, entry: PlanEntry) => {
    touched.set(id, entry);
    entries.push(entry);
  };
  const pending: { collection: Collection; incoming: Collection; modeMap: Map<ModeId, ModeId> }[] =
    [];

  for (const source of Object.values(incoming.collections)) {
    const match = Object.values(tokens.collections).find(
      (c) => collectionSlug(c) === collectionSlug(source),
    );
    if (!match) {
      const copy = clone(source);
      tokens.collections[copy.id] = copy;
      added.push(copy);
      for (const variable of Object.values(copy.variables)) {
        touch(variable.id, { collection: copy.name, variable: variable.name, status: "added" });
      }
      continue;
    }
    const modeMap = new Map<ModeId, ModeId>();
    for (const mode of source.modes) {
      const found = match.modes.find((m) => modeSlug(m) === modeSlug(mode));
      if (found) {
        modeMap.set(mode.id, found.id);
      } else {
        const added = { id: newId<"ModeId">(), name: mode.name };
        match.modes.push(added);
        modeMap.set(mode.id, added.id);
      }
    }
    for (const variable of Object.values(source.variables)) {
      const found = Object.values(match.variables).find(
        (v) => slugify(v.name) === slugify(variable.name),
      );
      if (found) varMap.set(variable.id, found.id);
    }
    pending.push({ collection: match, incoming: source, modeMap });
  }

  const remap = (value: Variable["values"][ModeId]) =>
    isAlias(value) ? { alias: varMap.get(value.alias) ?? value.alias } : value;

  for (const { collection, incoming: source, modeMap } of pending) {
    for (const variable of Object.values(source.variables)) {
      const existingId = varMap.get(variable.id);
      const current = existingId ? collection.variables[existingId] : undefined;
      const entry = { collection: collection.name, variable: variable.name };
      const values: Variable["values"] = {};
      for (const [modeId, value] of Object.entries(variable.values)) {
        const mapped = modeMap.get(modeId as ModeId);
        if (mapped) values[mapped] = remap(value);
      }
      if (!current) {
        const id = variable.id;
        collection.variables[id] = { ...clone(variable), values };
        touch(id, { ...entry, status: "added" });
        continue;
      }
      const merged: Variable = {
        ...current,
        values: { ...current.values, ...values },
        ...(variable.scopes ? { scopes: variable.scopes } : {}),
        ...(variable.description === undefined ? {} : { description: variable.description }),
        ...(variable.cssName === undefined ? {} : { cssName: variable.cssName }),
        ...(variable.hiddenFromPublishing === undefined
          ? {}
          : { hiddenFromPublishing: variable.hiddenFromPublishing }),
      };
      if (same(merged, current)) {
        entries.push({ ...entry, status: "unchanged" });
      } else if (policy === "skip") {
        entries.push({ ...entry, status: "skipped" });
      } else if (current.type !== variable.type) {
        entries.push({ ...entry, status: "skipped", reason: "type_mismatch" });
      } else {
        collection.variables[current.id] = clone(merged);
        touch(current.id, { ...entry, status: "changed" });
      }
    }
  }
  for (const collection of added) {
    for (const variable of Object.values(collection.variables)) {
      for (const [modeId, value] of Object.entries(variable.values)) {
        variable.values[modeId as ModeId] = remap(value);
      }
    }
  }
  repairAliases(existing, tokens, touched);
  return { tokens, entries, created: added.map((collection) => collection.id) };
}

/**
 * Removes the alias values the import wrote that are invalid in the merged result: aliases to a
 * variable of another type (names matched across type-conflicting variables), to a missing
 * variable, or that close a cycle. A changed variable gets its previous value back, an added one
 * loses the value (and is dropped when nothing is left); the entry says why. Repeats until the
 * alias graph of the imported variables is valid.
 */
function repairAliases(existing: TokenSet, tokens: TokenSet, touched: Map<VarId, PlanEntry>) {
  const restored = new Set<string>();
  for (;;) {
    const index = indexVariables(tokens);
    const bad = new Map<string, { id: VarId; mode: ModeId; reason: PlanEntry["reason"] }>();
    for (const id of touched.keys()) {
      const variable = index.get(id)?.variable;
      if (!variable) continue;
      for (const [mode, value] of Object.entries(variable.values)) {
        if (!isAlias(value)) continue;
        const target = index.get(value.alias)?.variable;
        const reason = !target
          ? "alias_missing"
          : target.type !== variable.type
            ? "alias_type_mismatch"
            : undefined;
        if (reason) bad.set(`${id}:${mode}`, { id, mode: mode as ModeId, reason });
      }
    }
    if (bad.size === 0) {
      for (const issue of analyzeAliases(index).issues) {
        if (issue.code !== "alias_cycle") continue;
        const members = new Set(issue.variables);
        for (const id of issue.variables) {
          const variable = index.get(id)?.variable;
          if (!touched.has(id) || !variable) continue;
          for (const [mode, value] of Object.entries(variable.values)) {
            if (
              isAlias(value) &&
              members.has(value.alias) &&
              reaches(index, value.alias, id, index.get(id)!.collection.id, mode as ModeId)
            ) {
              bad.set(`${id}:${mode}`, { id, mode: mode as ModeId, reason: "alias_cycle" });
            }
          }
        }
      }
    }
    if (bad.size === 0) return;
    for (const { id, mode, reason } of bad.values()) {
      const entry = index.get(id);
      const preview = touched.get(id);
      if (!entry || !preview) continue;
      const previous = existing.collections[entry.collection.id]?.variables[id]?.values[mode];
      const key = `${id}:${mode}`;
      // A value restored once and still invalid is removed, so the loop always ends.
      if (previous === undefined || restored.has(key)) delete entry.variable.values[mode];
      else entry.variable.values[mode] = clone(previous);
      restored.add(key);
      preview.reason = reason;
      if (Object.keys(entry.variable.values).length === 0) {
        delete entry.collection.variables[id];
        preview.status = "skipped";
      }
    }
  }
}

/**
 * True when following aliases from `from` can arrive at `goal` while the collection `collectionId`
 * is in `mode` (every other collection may be in any of its modes). Used to revert only the modes
 * of an alias that really close a cycle.
 */
function reaches(
  index: ReadonlyMap<VarId, VariableEntry>,
  from: VarId,
  goal: VarId,
  collectionId: Collection["id"],
  mode: ModeId,
): boolean {
  const seen = new Set<VarId>();
  const stack = [from];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (id === goal) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const entry = index.get(id);
    if (!entry) continue;
    const modes =
      entry.collection.id === collectionId ? [mode] : entry.collection.modes.map((m) => m.id);
    for (const modeId of modes) {
      const value = effectiveValue(entry.collection, entry.variable, modeId);
      if (isAlias(value)) stack.push(value.alias);
    }
  }
  return false;
}

function countOf(result: ImportResult) {
  const collections = Object.values(result.tokens.collections);
  return {
    collections: collections.length,
    modes: collections.reduce((sum, c) => sum + c.modes.length, 0),
    variables: collections.reduce((sum, c) => sum + Object.keys(c.variables).length, 0),
  };
}

export function previewImport(
  existing: TokenSet,
  result: ImportResult | null,
  policy: ConflictPolicy,
) {
  const found = result ? countOf(result) : null;
  const plan =
    result && found && found.variables > 0 ? planImport(existing, result.tokens, policy) : null;
  const failure =
    result && !plan ? result.issues.find((entry) => entry.severity === "error") : null;
  const conflicts = plan?.entries.some(
    (entry) => entry.status === "skipped" || entry.status === "changed",
  );
  const canApply =
    plan?.entries.some((entry) => entry.status === "added" || entry.status === "changed") ?? false;
  return { found, plan, failure, conflicts, canApply };
}
