import {
  Collection,
  ConflictError,
  EffectStyle,
  EffectStyleYShape,
  GridStyle,
  effectOrder,
  NotFoundError,
  ObjectAccessor,
  RecordAccessor,
  TextStyle,
  TokenSetYShape,
  ValidationError,
  VariableScope,
  newId,
  transact,
  yShape,
  type CollectionId,
  type DocOrigin,
  Mode,
  type Effect,
  type ModeId,
  type ProjectDocAccessor,
  type StyleId,
  type TokenSet,
  type Variable,
  type VariableType,
  type VariableValue,
  type VarId,
} from "@virta/schema";
import * as Y from "yjs";
import { z } from "zod";
import { mergeTokenSets } from "./merge";
import { collectionSlug, modeSlug, normalizeCssNameOverride, slugify } from "./names";
import { readTokenSet } from "./normalize";
import { createsAliasCycle, indexVariables, isAlias, resolveValue } from "./values";
import type { ImportPlan } from "./import-merge";

/*
 * Operations on `ProjectDoc.tokens`. Each one validates first, then mutates inside a single
 * transaction with the given origin. Writes touch single fields of the Y.Maps (one mode value,
 * one description, one style field), never a whole variable or collection, so concurrent edits
 * of different fields merge; modes and effects are shared maps inside their list, so a rename or
 * an effect field edit never replaces the item. Checks read the validated, normalized token set
 * (`readTokenSet`): rules that concurrent edits can still break (last mode, default mode, alias
 * cycles) are restored at read and generation time. Failures throw domain errors: `not_found`,
 * `validation`, `conflict`.
 */

type Project = ProjectDocAccessor;

export type TokenDependents = {
  variables: { collectionId: CollectionId; variableId: VarId; modeId: ModeId; target: VarId }[];
  styles: { kind: StyleKind; styleId: StyleId; field: string; target: VarId }[];
};

export type StyleKind = "text" | "effect" | "grid";

export type DeleteOptions = {
  /**
   * Delete even when other variables or styles reference the target. References are replaced
   * by the literal value the target resolved to in its default mode.
   */
  force?: boolean;
};

function invalid(path: (string | number)[], code: string, message: string): never {
  throw new ValidationError([{ path, code, message }]);
}

/** Parses with zod, mapping failures to a `validation` domain error. */
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new ValidationError(
    result.error.issues.map((issue) => ({
      path: issue.path.filter((part): part is string | number => typeof part !== "symbol"),
      code: issue.code,
      message: issue.message,
    })),
  );
}

function snapshot(project: Project): TokenSet {
  return readTokenSet(project).tokens;
}

/** Normalized token set keeping the stored aliases, cycles included, so every reference is found. */
function referenceSnapshot(project: Project): TokenSet {
  return readTokenSet(project, { breakCycles: false }).tokens;
}

/** Normalized (validated, repaired) collection; `not_found` when it is missing or invalid. */
function liveCollection(project: Project, id: CollectionId): Collection {
  const collection = snapshot(project).collections[id];
  if (!collection) throw new NotFoundError(`Collection ${id} not found`);
  return collection;
}

/** Normalized variable; `not_found` when it is missing or invalid. */
function liveVariable(project: Project, collectionId: CollectionId, id: VarId): Variable {
  const variable = liveCollection(project, collectionId).variables[id];
  if (!variable) throw new NotFoundError(`Variable ${id} not found in collection ${collectionId}`);
  return variable;
}

function liveMode(collection: Collection, modeId: ModeId): Mode {
  const mode = collection.modes.find((m) => m.id === modeId);
  if (!mode) throw new NotFoundError(`Mode ${modeId} not found`);
  return mode;
}

/**
 * Writes back what reading repaired in a collection (see `normalizeTokenSet`): a modes list or
 * variables map stored as plain values, a mode synthesized because concurrent deletions removed
 * them all, a default mode that no longer exists.
 */
function persistRepairs(project: Project, live: Collection, origin: DocOrigin) {
  const collection = collectionOf(project, live.id);
  const modes = collection.objects("modes");
  if (!modes) {
    collection.set("modes", live.modes, origin);
  } else if (!modes.toArray().some((entry) => Mode.safeParse(entry).success)) {
    modes.push(live.modes.slice(0, 1), origin);
  }
  if (!collection.record("variables")) collection.set("variables", live.variables, origin);
  if (collection.y.get("defaultModeId") !== live.defaultModeId) {
    collection.set("defaultModeId", live.defaultModeId, origin);
  }
}

/** Runs a write on a collection in one transaction, persisting the read-time repairs first. */
function editCollection(
  project: Project,
  collectionId: CollectionId,
  origin: DocOrigin,
  write: (live: Collection) => void,
) {
  const live = liveCollection(project, collectionId);
  transact(project.doc, origin, () => {
    persistRepairs(project, live, origin);
    write(live);
  });
}

/** Positions of the stored entries of a mode; entries that are not objects are skipped. */
function modeIndexes(project: Project, collectionId: CollectionId, modeId: ModeId): number[] {
  const indexes: number[] = [];
  modesOf(project, collectionId)
    .toArray()
    .forEach((entry: unknown, index) => {
      if (typeof entry === "object" && entry !== null && "id" in entry && entry.id === modeId) {
        indexes.push(index);
      }
    });
  return indexes;
}

/** Sets (or removes, with `undefined`) one mode value, even when the stored values are a plain object. */
function writeValue(
  project: Project,
  collectionId: CollectionId,
  variable: Variable,
  modeId: ModeId,
  value: Variable["values"][ModeId] | undefined,
  origin: DocOrigin,
) {
  const accessor = variableOf(project, collectionId, variable.id);
  const values = accessor.record("values");
  if (values) {
    if (value === undefined) values.delete(modeId, origin);
    else values.set(modeId, value, origin);
    return;
  }
  const next = { ...variable.values };
  if (value === undefined) delete next[modeId];
  else next[modeId] = value;
  accessor.set("values", next, origin);
}

function collectionsOf(project: Project) {
  const collections = project.tokens.record("collections");
  if (!collections) throw new Error("Token set is not initialized");
  return collections;
}

function collectionOf(project: Project, id: CollectionId) {
  const collection = collectionsOf(project).at(id);
  if (!collection) throw new NotFoundError(`Collection ${id} not found`);
  return collection;
}

function variablesOf(project: Project, id: CollectionId) {
  const variables = collectionOf(project, id).record("variables");
  if (!variables) throw new Error(`Collection ${id} has no variables map`);
  return variables;
}

function variableOf(project: Project, collectionId: CollectionId, id: VarId) {
  const variable = variablesOf(project, collectionId).at(id);
  if (!variable) throw new NotFoundError(`Variable ${id} not found in collection ${collectionId}`);
  return variable;
}

function modesOf(project: Project, id: CollectionId) {
  const modes = collectionOf(project, id).objects("modes");
  if (!modes) throw new Error(`Collection ${id} has no modes list`);
  return modes;
}

function cleanName(name: string, path: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) invalid([path], "empty_name", "Name must not be empty");
  return trimmed;
}

function cleanHierarchicalName(name: string): string {
  const trimmed = cleanName(name, "name");
  if (trimmed.split("/").some((segment) => segment.trim().length === 0)) {
    invalid(["name"], "invalid_name", "Name segments must not be empty");
  }
  if (slugify(trimmed).length === 0) {
    invalid(["name"], "invalid_name", "Name needs at least one letter or digit");
  }
  return trimmed;
}

function assertUniqueCollectionName(tokens: TokenSet, name: string, except?: CollectionId) {
  const slug = collectionSlug({ id: "", name });
  const clash = Object.values(tokens.collections).find(
    (c) => c.id !== except && collectionSlug(c) === slug,
  );
  if (clash) throw new ConflictError(`Collection name "${name}" is already used`, { name });
}

function assertUniqueModeName(modes: readonly Mode[], name: string, except?: ModeId) {
  const slug = modeSlug({ id: "", name });
  if (modes.some((m) => m.id !== except && modeSlug(m) === slug)) {
    throw new ConflictError(`Mode name "${name}" is already used`, { name });
  }
}

function assertUniqueVariableName(
  collection: { variables: Record<string, Variable> },
  name: string,
  except?: VarId,
) {
  const slug = slugify(name);
  const clash = Object.values(collection.variables).find(
    (v) => v.id !== except && slugify(v.name) === slug,
  );
  if (clash) throw new ConflictError(`Variable name "${name}" is already used`, { name });
}

function defaultValue(type: VariableType): VariableValue {
  switch (type) {
    case "color":
      return "#000000";
    case "number":
      return 0;
    case "string":
      return "";
    case "boolean":
      return false;
  }
}

function matchesType(type: VariableType, value: unknown): value is VariableValue {
  switch (type) {
    case "color":
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
  }
}

function uniqueCopyName(tokens: TokenSet, base: string): string {
  let candidate = `${base} copy`;
  for (
    let n = 2;
    Object.values(tokens.collections).some(
      (c) => collectionSlug(c) === collectionSlug({ id: "", name: candidate }),
    );
    n += 1
  ) {
    candidate = `${base} copy ${n}`;
  }
  return candidate;
}

/* Collections */

export function createCollection(
  project: Project,
  input: { name: string; modeName?: string },
  origin: DocOrigin,
): { collectionId: CollectionId; modeId: ModeId } {
  const name = cleanName(input.name, "name");
  assertUniqueCollectionName(snapshot(project), name);
  const mode: Mode = {
    id: newId<"ModeId">(),
    name: cleanName(input.modeName ?? "Mode 1", "modeName"),
  };
  const collection = parse(Collection, {
    id: newId<"CollectionId">(),
    name,
    modes: [mode],
    defaultModeId: mode.id,
    variables: {},
  });
  collectionsOf(project).set(collection.id, collection, origin);
  return { collectionId: collection.id, modeId: mode.id };
}

export function renameCollection(
  project: Project,
  id: CollectionId,
  name: string,
  origin: DocOrigin,
): void {
  liveCollection(project, id);
  const clean = cleanName(name, "name");
  assertUniqueCollectionName(snapshot(project), clean, id);
  editCollection(project, id, origin, () => collectionOf(project, id).set("name", clean, origin));
}

export function deleteCollection(
  project: Project,
  id: CollectionId,
  origin: DocOrigin,
  options: DeleteOptions = {},
): TokenDependents {
  collectionOf(project, id);
  const tokens = referenceSnapshot(project);
  const targets = new Set(Object.keys(tokens.collections[id]?.variables ?? {}) as VarId[]);
  const dependents = checkDependents(tokens, targets, options);
  transact(project.doc, origin, () => {
    detachDependents(project, tokens, dependents, origin);
    collectionsOf(project).delete(id, origin);
  });
  return dependents;
}

/** Copies a collection with new ids; aliases between its own variables point to the copies. */
export function duplicateCollection(
  project: Project,
  id: CollectionId,
  origin: DocOrigin,
  options: { name?: string } = {},
): CollectionId {
  const tokens = snapshot(project);
  const source = tokens.collections[id];
  if (!source) throw new NotFoundError(`Collection ${id} not found`);
  const name =
    options.name === undefined
      ? uniqueCopyName(tokens, source.name)
      : cleanName(options.name, "name");
  assertUniqueCollectionName(tokens, name);

  const modeIds = new Map<ModeId, ModeId>(source.modes.map((m) => [m.id, newId<"ModeId">()]));
  const varIds = new Map<VarId, VarId>(
    Object.keys(source.variables).map((v) => [v as VarId, newId<"VarId">()]),
  );
  const variables: Record<string, Variable> = {};
  for (const variable of Object.values(source.variables)) {
    const values: Variable["values"] = {};
    for (const [modeId, value] of Object.entries(variable.values)) {
      const mapped = modeIds.get(modeId as ModeId);
      if (!mapped) continue;
      values[mapped] = isAlias(value) ? { alias: varIds.get(value.alias) ?? value.alias } : value;
    }
    const copyId = varIds.get(variable.id) ?? variable.id;
    variables[copyId] = {
      ...variable,
      id: copyId,
      values,
      ...(variable.scopes ? { scopes: [...variable.scopes] } : {}),
    };
  }
  const defaultModeId = modeIds.get(source.defaultModeId) ?? source.defaultModeId;
  const copy = parse(Collection, {
    id: newId<"CollectionId">(),
    name,
    modes: source.modes.map((m) => ({ id: modeIds.get(m.id) ?? m.id, name: m.name })),
    defaultModeId,
    variables,
  });
  collectionsOf(project).set(copy.id, copy, origin);
  return copy.id;
}

function sameValue(a: Variable["values"][ModeId], b: Variable["values"][ModeId]): boolean {
  if (a === b) return true;
  return isAlias(a) && isAlias(b) && a.alias === b.alias;
}

function sameScopes(a: Variable["scopes"], b: Variable["scopes"]): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((scope, index) => scope === right[index]);
}

/**
 * Writes the result of `planImport` into the project in one transaction: collections the import
 * created are added whole, and so are new variables; for a variable that already exists only the
 * mode values and fields that differ are written, one at a time, so a concurrent edit of another
 * mode or field survives. New modes are appended and filled from the default mode like `addMode`
 * does. `plan` must come from the current token set of the project; a matched collection that no
 * longer exists is a `not_found` error and nothing is written.
 */
export function applyImportPlan(project: Project, plan: ImportPlan, origin: DocOrigin): void {
  const current = snapshot(project);
  const created = new Set<string>(plan.created);
  for (const merged of Object.values(plan.tokens.collections)) {
    if (!created.has(merged.id) && !current.collections[merged.id]) {
      throw new NotFoundError(`Collection ${merged.id} not found`);
    }
  }
  transact(project.doc, origin, () => {
    for (const merged of Object.values(plan.tokens.collections)) {
      const before = current.collections[merged.id];
      if (!before) {
        collectionsOf(project).set(merged.id, parse(Collection, merged), origin);
        continue;
      }
      persistRepairs(project, before, origin);
      const known = new Set(before.modes.map((mode) => mode.id));
      const added = merged.modes.filter((mode) => !known.has(mode.id));
      if (added.length > 0) modesOf(project, merged.id).push(added, origin);
      for (const variable of Object.values(merged.variables)) {
        const values = { ...variable.values };
        const initial = values[merged.defaultModeId];
        for (const mode of added) {
          if (values[mode.id] === undefined && initial !== undefined) values[mode.id] = initial;
        }
        const previous = before.variables[variable.id];
        if (!previous) {
          variablesOf(project, merged.id).set(variable.id, { ...variable, values }, origin);
          continue;
        }
        for (const [modeId, value] of Object.entries(values)) {
          const old = previous.values[modeId as ModeId];
          if (old === undefined || !sameValue(old, value)) {
            writeValue(project, merged.id, previous, modeId as ModeId, value, origin);
          }
        }
        const accessor = variableOf(project, merged.id, variable.id);
        if (!sameScopes(previous.scopes, variable.scopes)) {
          accessor.set("scopes", variable.scopes, origin);
        }
        for (const field of ["description", "cssName", "hiddenFromPublishing"] as const) {
          if (previous[field] !== variable[field]) accessor.set(field, variable[field], origin);
        }
      }
    }
  });
}

/* Modes */

/** Adds a mode (unique by slug); every variable starts with the value it has in the default mode. */
export function addMode(
  project: Project,
  collectionId: CollectionId,
  name: string,
  origin: DocOrigin,
): ModeId {
  const clean = cleanName(name, "name");
  assertUniqueModeName(liveCollection(project, collectionId).modes, clean);
  const mode: Mode = { id: newId<"ModeId">(), name: clean };
  editCollection(project, collectionId, origin, (live) => {
    modesOf(project, collectionId).push([mode], origin);
    for (const variable of Object.values(live.variables)) {
      const initial = variable.values[live.defaultModeId];
      if (initial !== undefined) {
        writeValue(project, collectionId, variable, mode.id, initial, origin);
      }
    }
  });
  return mode.id;
}

export function renameMode(
  project: Project,
  collectionId: CollectionId,
  modeId: ModeId,
  name: string,
  origin: DocOrigin,
): void {
  const live = liveCollection(project, collectionId);
  liveMode(live, modeId);
  const clean = cleanName(name, "name");
  assertUniqueModeName(live.modes, clean, modeId);
  editCollection(project, collectionId, origin, () => {
    const modes = modesOf(project, collectionId);
    for (const index of modeIndexes(project, collectionId, modeId).reverse()) {
      const entry = modes.at(index);
      if (entry) {
        entry.set("name", clean, origin);
      } else {
        // A plain entry written before modes were shared maps: replace it once with a shared map.
        modes.delete(index, 1, origin);
        modes.insert(index, [{ id: modeId, name: clean }], origin);
      }
    }
  });
}

export function setDefaultMode(
  project: Project,
  collectionId: CollectionId,
  modeId: ModeId,
  origin: DocOrigin,
): void {
  liveMode(liveCollection(project, collectionId), modeId);
  editCollection(project, collectionId, origin, () => {
    collectionOf(project, collectionId).set("defaultModeId", modeId, origin);
  });
}

/** Removes a mode and its values. The last mode cannot be removed; deleting the default mode makes the first remaining one the default. */
export function deleteMode(
  project: Project,
  collectionId: CollectionId,
  modeId: ModeId,
  origin: DocOrigin,
): void {
  const live = liveCollection(project, collectionId);
  liveMode(live, modeId);
  if (live.modes.length <= 1) {
    invalid(["modeId"], "last_mode", "A collection needs at least one mode");
  }
  editCollection(project, collectionId, origin, () => {
    const modes = modesOf(project, collectionId);
    for (const index of modeIndexes(project, collectionId, modeId).reverse()) {
      modes.delete(index, 1, origin);
    }
    if (live.defaultModeId === modeId) {
      const next = live.modes.find((m) => m.id !== modeId);
      if (next) collectionOf(project, collectionId).set("defaultModeId", next.id, origin);
    }
    for (const variable of Object.values(live.variables)) {
      if (modeId in variable.values) {
        writeValue(project, collectionId, variable, modeId, undefined, origin);
      }
    }
  });
}

/* Variables */

export type NewVariable = {
  name: string;
  type: VariableType;
  /** Literal values keyed by mode id; modes without one get the type's default. */
  values?: Record<string, VariableValue>;
  scopes?: Variable["scopes"];
  cssName?: string;
  description?: string;
  hiddenFromPublishing?: boolean;
};

export function createVariable(
  project: Project,
  collectionId: CollectionId,
  input: NewVariable,
  origin: DocOrigin,
): Variable {
  const collection = liveCollection(project, collectionId);
  const name = cleanHierarchicalName(input.name);
  assertUniqueVariableName(collection, name);
  const values: Variable["values"] = {};
  for (const mode of collection.modes) {
    const value = input.values?.[mode.id] ?? defaultValue(input.type);
    if (!matchesType(input.type, value)) {
      invalid(["values", mode.id], "type_mismatch", `Value does not match type "${input.type}"`);
    }
    values[mode.id] = value;
  }
  const cssName = input.cssName === undefined ? undefined : checkedCssName(input.cssName);
  const variable: Variable = {
    id: newId<"VarId">(),
    name,
    type: input.type,
    values,
    ...(input.scopes?.length ? { scopes: parse(z.array(VariableScope), input.scopes) } : {}),
    ...(cssName ? { cssName } : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.hiddenFromPublishing === undefined
      ? {}
      : { hiddenFromPublishing: input.hiddenFromPublishing }),
  };
  editCollection(project, collectionId, origin, () => {
    variablesOf(project, collectionId).set(variable.id, variable, origin);
  });
  return variable;
}

export function renameVariable(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  name: string,
  origin: DocOrigin,
): void {
  liveVariable(project, collectionId, id);
  const clean = cleanHierarchicalName(name);
  assertUniqueVariableName(liveCollection(project, collectionId), clean, id);
  editCollection(project, collectionId, origin, () => {
    variableOf(project, collectionId, id).set("name", clean, origin);
  });
}

/**
 * Deletes a variable. When other variables or styles reference it the call throws a `conflict`
 * listing them in `details.dependents`, unless `force` is set (see `DeleteOptions`).
 */
export function deleteVariable(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  origin: DocOrigin,
  options: DeleteOptions = {},
): TokenDependents {
  variableOf(project, collectionId, id);
  const tokens = referenceSnapshot(project);
  const dependents = checkDependents(tokens, new Set([id]), options);
  editCollection(project, collectionId, origin, () => {
    detachDependents(project, tokens, dependents, origin);
    variablesOf(project, collectionId).delete(id, origin);
  });
  return dependents;
}

/** Sets a literal value in one mode, replacing a literal or an alias. */
export function setValue(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  modeId: ModeId,
  value: VariableValue,
  origin: DocOrigin,
): void {
  const variable = liveVariable(project, collectionId, id);
  liveMode(liveCollection(project, collectionId), modeId);
  if (!matchesType(variable.type, value)) {
    invalid(["value"], "type_mismatch", `Value does not match type "${variable.type}"`);
  }
  editCollection(project, collectionId, origin, () => {
    writeValue(project, collectionId, variable, modeId, value, origin);
  });
}

/**
 * Makes a mode value an alias of another variable; rejects type mismatches and cycles that a mode
 * selection can realize (opposite aliases in two modes of the same collection are allowed). The
 * target may be a variable of a linked library (`linked`, from `publishedTokenSet`, M5-14).
 */
export function setAlias(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  modeId: ModeId,
  target: VarId,
  origin: DocOrigin,
  linked: readonly TokenSet[] = [],
): void {
  const variable = liveVariable(project, collectionId, id);
  liveMode(liveCollection(project, collectionId), modeId);
  const index = indexVariables(mergeTokenSets(snapshot(project), linked));
  const targetEntry = index.get(target);
  if (!targetEntry) throw new NotFoundError(`Variable ${target} not found`);
  if (targetEntry.variable.type !== variable.type) {
    invalid(["target"], "type_mismatch", "Alias target has a different type");
  }
  if (createsAliasCycle(index, id, modeId, target)) {
    invalid(["target"], "alias_cycle", "Alias would create a cycle");
  }
  editCollection(project, collectionId, origin, () => {
    writeValue(project, collectionId, variable, modeId, { alias: target }, origin);
  });
}

export function setScopes(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  scopes: Variable["scopes"],
  origin: DocOrigin,
): void {
  liveVariable(project, collectionId, id);
  const parsed = scopes === undefined ? [] : parse(z.array(VariableScope), scopes);
  const next = parsed.length > 0 ? [...new Set(parsed)] : undefined;
  editCollection(project, collectionId, origin, () => {
    variableOf(project, collectionId, id).set("scopes", next, origin);
  });
}

export function setDescription(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  description: string | undefined,
  origin: DocOrigin,
): void {
  liveVariable(project, collectionId, id);
  editCollection(project, collectionId, origin, () => {
    variableOf(project, collectionId, id).set("description", description || undefined, origin);
  });
}

/** Sets or clears (`undefined` or empty) the custom property name override. */
export function setCssName(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  cssName: string | undefined,
  origin: DocOrigin,
): void {
  liveVariable(project, collectionId, id);
  const next = cssName ? checkedCssName(cssName) : undefined;
  editCollection(project, collectionId, origin, () => {
    variableOf(project, collectionId, id).set("cssName", next, origin);
  });
}

export function setHiddenFromPublishing(
  project: Project,
  collectionId: CollectionId,
  id: VarId,
  hidden: boolean,
  origin: DocOrigin,
): void {
  liveVariable(project, collectionId, id);
  editCollection(project, collectionId, origin, () => {
    variableOf(project, collectionId, id).set("hiddenFromPublishing", hidden || undefined, origin);
  });
}

function checkedCssName(value: string): string {
  const normalized = normalizeCssNameOverride(value);
  if (!normalized) invalid(["cssName"], "invalid_css_name", "Not a valid custom property name");
  return normalized;
}

/* Dependents */

type Bound = { field: string; target: VarId };

function bindingsOf(kind: StyleKind, style: TextStyle | EffectStyle | GridStyle): Bound[] {
  const out: Bound[] = [];
  const add = (field: string, value: unknown) => {
    if (typeof value === "object" && value !== null && "var" in value) {
      out.push({ field, target: value.var as VarId });
    }
  };
  if (kind === "text") {
    const s = style as TextStyle;
    add("fontFamily", s.fontFamily);
    add("fontWeight", s.fontWeight);
    add("fontSize", s.fontSize);
    add("lineHeight", s.lineHeight);
    add("letterSpacing", s.letterSpacing);
  } else if (kind === "effect") {
    (style as EffectStyle).effects.forEach((effect, i) => {
      if ("color" in effect) add(`effects.${i}.color`, effect.color);
    });
  } else {
    const s = style as GridStyle;
    add("gutter", s.gutter);
    add("margin", s.margin);
  }
  return out;
}

const STYLE_KEYS = { text: "textStyles", effect: "effectStyles", grid: "gridStyles" } as const;

/** Variables and styles that reference any of `targets` (references among the targets themselves are ignored). */
export function findDependents(tokens: TokenSet, targets: ReadonlySet<VarId>): TokenDependents {
  const result: TokenDependents = { variables: [], styles: [] };
  for (const collection of Object.values(tokens.collections)) {
    for (const variable of Object.values(collection.variables)) {
      if (targets.has(variable.id)) continue;
      for (const [modeId, value] of Object.entries(variable.values)) {
        if (isAlias(value) && targets.has(value.alias)) {
          result.variables.push({
            collectionId: collection.id,
            variableId: variable.id,
            modeId: modeId as ModeId,
            target: value.alias,
          });
        }
      }
    }
  }
  const styles: Record<StyleKind, (TextStyle | EffectStyle | GridStyle)[]> = {
    text: Object.values(tokens.textStyles),
    effect: Object.values(tokens.effectStyles),
    grid: Object.values(tokens.gridStyles),
  };
  for (const kind of ["text", "effect", "grid"] as const) {
    for (const style of styles[kind]) {
      for (const { field, target } of bindingsOf(kind, style)) {
        if (targets.has(target)) result.styles.push({ kind, styleId: style.id, field, target });
      }
    }
  }
  return result;
}

export function hasDependents(dependents: TokenDependents): boolean {
  return dependents.variables.length > 0 || dependents.styles.length > 0;
}

/** Dependents of `targets`; throws a `conflict` listing them unless `force` is set. */
function checkDependents(
  tokens: TokenSet,
  targets: ReadonlySet<VarId>,
  options: DeleteOptions,
): TokenDependents {
  const dependents = findDependents(tokens, targets);
  if (hasDependents(dependents) && !options.force) {
    throw new ConflictError("Variable is referenced by other variables or styles", { dependents });
  }
  return dependents;
}

/** Replaces each reference by the literal its target resolves to; runs inside the caller's transaction. */
function detachDependents(
  project: Project,
  tokens: TokenSet,
  dependents: TokenDependents,
  origin: DocOrigin,
) {
  if (!hasDependents(dependents)) return;
  const index = indexVariables(tokens);
  for (const ref of dependents.variables) {
    const variable = tokens.collections[ref.collectionId]?.variables[ref.variableId];
    if (!variable) continue;
    const literal = resolveValue(index, ref.target);
    writeValue(project, ref.collectionId, variable, ref.modeId, literal, origin);
  }
  for (const ref of dependents.styles) {
    detachStyleBinding(project, ref, resolveValue(index, ref.target), origin);
  }
}

function detachStyleBinding(
  project: Project,
  ref: TokenDependents["styles"][number],
  literal: VariableValue | undefined,
  origin: DocOrigin,
) {
  if (ref.field.startsWith("effects.")) {
    const color = typeof literal === "string" ? literal : "#000000";
    const effects = effectsOf(project, ref.styleId, origin);
    const position = displayOrder(effects)[Number(ref.field.split(".")[1])];
    if (position !== undefined) effects.at(position)?.update({ color }, origin);
    return;
  }
  const style = styleObject(project, ref.kind, ref.styleId);
  const numeric = !["fontFamily"].includes(ref.field);
  const replacement = numeric
    ? typeof literal === "number" || (ref.field === "lineHeight" && typeof literal === "string")
      ? literal
      : 0
    : typeof literal === "string"
      ? literal
      : "";
  style.set(ref.field as never, replacement, origin);
}

/* Styles */

const PLAIN_STYLE_SHAPE = yShape.object({});
type StyleShape = typeof EffectStyleYShape | typeof PLAIN_STYLE_SHAPE;

function recordOf(project: Project, kind: StyleKind) {
  const raw = project.tokens.y.get(STYLE_KEYS[kind]);
  if (!(raw instanceof Y.Map)) throw new Error("Token set is not initialized");
  const shape = TokenSetYShape.fields[STYLE_KEYS[kind]];
  return new RecordAccessor<Record<string, unknown>, typeof shape>(raw, shape);
}

function styleObject(project: Project, kind: StyleKind, id: StyleId) {
  const map = recordOf(project, kind).y.get(id);
  if (!(map instanceof Y.Map)) throw new NotFoundError(`Style ${id} not found`);
  const shape: StyleShape = kind === "effect" ? EffectStyleYShape : PLAIN_STYLE_SHAPE;
  return new ObjectAccessor<Record<string, unknown>, StyleShape>(map, shape);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Effects of an effect style as shared maps. Effects stored as plain values by an older schema
 * are converted in place, one entry at a time; entries that already are shared maps are kept.
 */
function effectsOf(project: Project, id: StyleId, origin: DocOrigin) {
  const map = recordOf(project, "effect").y.get(id);
  if (!(map instanceof Y.Map)) throw new NotFoundError(`Style ${id} not found`);
  const style = new ObjectAccessor<EffectStyle, typeof EffectStyleYShape>(map, EffectStyleYShape);
  if (!style.objects("effects")) {
    const raw: unknown = map.get("effects");
    style.set("effects", (Array.isArray(raw) ? raw.filter(isObject) : []) as Effect[], origin);
  }
  const effects = style.objects("effects");
  if (!effects) throw new Error(`Effect style ${id} has no effects list`);
  for (let index = effects.length - 1; index >= 0; index -= 1) {
    const entry: unknown = effects.get(index);
    if (effects.at(index) || !isObject(entry)) continue;
    effects.delete(index, 1, origin);
    effects.insert(index, [withOrder(entry, effectOrder(entry, index))], origin);
  }
  // Entries without an `order` (older content) get their current position, so deleting an
  // entry before them can no longer move them.
  (effects.toArray() as unknown[]).forEach((entry, index) => {
    if (isObject(entry) && typeof entry.order !== "number") {
      effects.at(index)?.update(withOrder({}, index), origin);
    }
  });
  return effects;
}

/**
 * A stored effect with its display `order` (see `effectOrder`). The field is not part of the
 * `Effect` type: reading sorts by it and drops it.
 */
function withOrder<T extends object>(effect: T, order: number): Effect {
  return { ...effect, order } as unknown as Effect;
}

/** JSON with sorted keys, to compare effects regardless of field order. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** A stored effect without its `order` field. */
function effectContent(entry: unknown): unknown {
  if (!isObject(entry)) return entry;
  return Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "order"));
}

/** Stored positions of the effects in display order (see `effectOrder`). */
function displayOrder(effects: ReturnType<typeof effectsOf>): number[] {
  return (effects.toArray() as unknown[])
    .map((entry, index) => ({ index, order: effectOrder(entry, index) }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(({ index }) => index);
}

/**
 * New `order` values for a sequence of current orders (`undefined` for new entries): the longest
 * increasing run of current orders is kept and only the other entries get a value, fractional
 * between their kept neighbours. Returns `undefined` where the current order stays.
 */
function assignOrders(current: readonly (number | undefined)[]): (number | undefined)[] {
  const tails: number[] = [];
  const previous = new Map<number, number | undefined>();
  current.forEach((order, position) => {
    if (order === undefined) return;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (current[tails[mid]!]! < order) lo = mid + 1;
      else hi = mid;
    }
    previous.set(position, lo > 0 ? tails[lo - 1] : undefined);
    tails[lo] = position;
  });
  const keep = new Set<number>();
  for (let p = tails.at(-1); p !== undefined; p = previous.get(p)) keep.add(p);

  const result: (number | undefined)[] = current.map(() => undefined);
  let fits = true;
  for (let start = 0; start < current.length;) {
    if (keep.has(start)) {
      start += 1;
      continue;
    }
    let end = start;
    while (end < current.length && !keep.has(end)) end += 1;
    const lo = start > 0 ? current[start - 1] : undefined;
    const hi = end < current.length ? current[end] : undefined;
    const count = end - start;
    for (let k = 0; k < count; k += 1) {
      let value: number;
      if (lo === undefined && hi === undefined) value = k;
      else if (lo === undefined) value = hi! - (count - k);
      else if (hi === undefined) value = lo + k + 1;
      else value = lo + ((hi - lo) * (k + 1)) / (count + 1);
      if ((lo !== undefined && !(value > lo)) || (hi !== undefined && !(value < hi))) fits = false;
      result[start + k] = value;
    }
    start = end;
  }
  if (fits) return result;
  // The gaps became too small to split: renumber every entry whose order changes.
  return current.map((order, position) => (order === position ? undefined : position));
}

/**
 * Writes a new effects list in linear time without moving shared maps. Effects identical to a
 * stored one keep that entry; the remaining new effects edit the remaining stored ones in order,
 * field by field; stored effects left over are deleted and new ones appended. The display order
 * is the `order` field, so reordering rewrites only `order`, and peers editing an effect (or
 * removing another one) at the same time merge.
 */
function writeEffects(project: Project, id: StyleId, next: readonly Effect[], origin: DocOrigin) {
  const effects = effectsOf(project, id, origin);
  const stored = displayOrder(effects).map((index) => {
    const entry: unknown = effects.get(index);
    return { map: effects.at(index), order: effectOrder(entry, index), entry, index };
  });
  const byContent = new Map<string, number[]>();
  stored.forEach((item, k) => {
    if (!item.map) return;
    const key = stableJson(effectContent(item.entry));
    byContent.set(key, [...(byContent.get(key) ?? []), k]);
  });
  const match: (number | undefined)[] = next.map((effect) =>
    byContent.get(stableJson(effect))?.shift(),
  );
  const used = new Set(match.filter((k): k is number => k !== undefined));
  const free = stored.flatMap((item, k) => (used.has(k) || !item.map ? [] : [k]));
  let cursor = 0;
  const edited = new Set<number>();
  next.forEach((_, j) => {
    if (match[j] !== undefined || cursor >= free.length) return;
    match[j] = free[cursor];
    edited.add(j);
    cursor += 1;
  });
  const kept = new Set(match.filter((k): k is number => k !== undefined));
  const orders = assignOrders(match.map((k) => (k === undefined ? undefined : stored[k]!.order)));

  next.forEach((effect, j) => {
    const k = match[j];
    const map = k === undefined ? undefined : stored[k]!.map;
    const order = orders[j];
    if (!map) return;
    const patch: Record<string, unknown> = order === undefined ? {} : { order };
    if (edited.has(j)) {
      const current = effectContent(stored[k!]!.entry) as Record<string, unknown>;
      for (const [key, value] of Object.entries(effect)) {
        if (stableJson(current[key]) !== stableJson(value)) patch[key] = value;
      }
      for (const key of Object.keys(current)) if (!(key in effect)) patch[key] = undefined;
    }
    if (Object.keys(patch).length > 0) map.update(patch, origin);
  });
  const removed = stored
    .filter((_, k) => !kept.has(k))
    .map((item) => item.index)
    .sort((a, b) => b - a);
  for (const index of removed) effects.delete(index, 1, origin);
  const added = next.flatMap((effect, j) =>
    match[j] === undefined ? [withOrder(effect, orders[j] ?? j)] : [],
  );
  if (added.length > 0) effects.push(added, origin);
}

const STYLE_TYPES: Record<StyleKind, Record<string, VariableType[]>> = {
  text: {
    fontFamily: ["string"],
    fontWeight: ["number"],
    fontSize: ["number"],
    lineHeight: ["number", "string"],
    letterSpacing: ["number"],
  },
  effect: { color: ["color"] },
  grid: { gutter: ["number"], margin: ["number"] },
};

function assertBindings(
  tokens: TokenSet,
  kind: StyleKind,
  style: TextStyle | EffectStyle | GridStyle,
) {
  const index = indexVariables(tokens);
  for (const { field, target } of bindingsOf(kind, style)) {
    const entry = index.get(target);
    if (!entry) invalid([field], "missing_variable", `Variable ${target} not found`);
    const allowed = STYLE_TYPES[kind][field.split(".").at(-1) ?? field];
    if (allowed && !allowed.includes(entry.variable.type)) {
      invalid(
        [field],
        "type_mismatch",
        `Variable type "${entry.variable.type}" cannot be bound here`,
      );
    }
  }
}

function styleOps<S extends { id: StyleId; name: string }>(kind: StyleKind, schema: z.ZodType<S>) {
  const key = STYLE_KEYS[kind];
  const entries = (tokens: TokenSet) => tokens[key] as unknown as Record<string, S>;
  const assertUniqueName = (tokens: TokenSet, name: string, except?: StyleId) => {
    const slug = slugify(name);
    const clash = Object.values(entries(tokens)).find(
      (s) => s.id !== except && slugify(s.name) === slug,
    );
    if (clash) throw new ConflictError(`Style name "${name}" is already used`, { name });
  };
  const check = (tokens: TokenSet, style: S) => {
    if (slugify(style.name).length === 0) {
      invalid(["name"], "invalid_name", "Name needs at least one letter or digit");
    }
    assertBindings(tokens, kind, style as never);
  };

  return {
    create: (project: Project, input: Omit<S, "id">, origin: DocOrigin): S => {
      const tokens = snapshot(project);
      const style = parse(schema, { ...input, id: newId<"StyleId">() });
      check(tokens, style);
      assertUniqueName(tokens, style.name);
      const stored =
        kind === "effect"
          ? {
              ...style,
              effects: (style as unknown as EffectStyle).effects.map((e, order) => ({
                ...e,
                order,
              })),
            }
          : style;
      recordOf(project, kind).set(style.id, stored, origin);
      return style;
    },
    update: (
      project: Project,
      id: StyleId,
      patch: Partial<Omit<S, "id">>,
      origin: DocOrigin,
    ): S => {
      const tokens = snapshot(project);
      const current = entries(tokens)[id];
      if (!current) throw new NotFoundError(`Style ${id} not found`);
      const merged = parse(schema, { ...current, ...patch, id });
      check(tokens, merged);
      assertUniqueName(tokens, merged.name, id);
      const object = styleObject(project, kind, id);
      transact(project.doc, origin, () => {
        for (const field of Object.keys(patch)) {
          const value = (merged as Record<string, unknown>)[field];
          if (kind === "effect" && field === "effects") {
            writeEffects(project, id, value as Effect[], origin);
          } else {
            object.set(field, value, origin);
          }
        }
      });
      return merged;
    },
    remove: (project: Project, id: StyleId, origin: DocOrigin): void => {
      if (!entries(snapshot(project))[id]) throw new NotFoundError(`Style ${id} not found`);
      recordOf(project, kind).delete(id, origin);
    },
  };
}

const textOps = styleOps("text", TextStyle);
const effectOps = styleOps("effect", EffectStyle);
const gridOps = styleOps("grid", GridStyle);

export const createTextStyle = textOps.create;
export const updateTextStyle = textOps.update;
export const deleteTextStyle = textOps.remove;
export const createEffectStyle = effectOps.create;
export const updateEffectStyle = effectOps.update;
export const deleteEffectStyle = effectOps.remove;
export const createGridStyle = gridOps.create;
export const updateGridStyle = gridOps.update;
export const deleteGridStyle = gridOps.remove;
