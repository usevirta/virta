import {
  newId,
  type Collection,
  type ModeId,
  type Variable,
  type VariableScope,
  type VariableType,
  type VariableValue,
  type VarId,
} from "@virta/schema";
import {
  cleanImportedName,
  FORBIDDEN_KEYS,
  finalizeCollections,
  issue,
  isRecord,
  knownScopes,
  MAX_IMPORT_COLLECTIONS,
  MAX_IMPORT_FILES,
  MAX_IMPORT_MODES,
  MAX_IMPORT_STRING,
  own,
  readJson,
  type ImportIssue,
  type ImportResult,
} from "../import-shared";
import { modeSlug, normalizeCssNameOverride, slugify } from "../names";
import { dtcgColorToCss } from "./color";
import { aliasPath, EXT_COLLECTION, EXT_MODES, EXT_VARIABLE } from "./format";

export type DtcgFile = {
  /** File name, used in reports and (without extension) as the mode name in the one-file-per-mode convention. */
  name: string;
  /** JSON text, or an already parsed object. */
  content: unknown;
};

export type DtcgImportOptions = {
  /** Collection that receives the tokens outside any Virta collection group. Default `Imported`. */
  collectionName?: string;
  /** Mode name of a single plain file. Default `Mode 1`. */
  modeName?: string;
};

type Kind = "color" | "dimension" | "number" | "fontFamily" | "fontWeight" | "string" | "boolean";

const KINDS: ReadonlyMap<string, Kind> = new Map([
  ["color", "color"],
  ["dimension", "dimension"],
  ["number", "number"],
  ["fontFamily", "fontFamily"],
  ["fontWeight", "fontWeight"],
  ["string", "string"],
  ["boolean", "boolean"],
]);

const VARIABLE_TYPE: Record<Kind, VariableType> = {
  color: "color",
  dimension: "number",
  number: "number",
  fontFamily: "string",
  fontWeight: "number",
  string: "string",
  boolean: "boolean",
};

const DEFAULT_SCOPES: Partial<Record<Kind, VariableScope[]>> = {
  dimension: ["size"],
  fontFamily: ["font-family"],
  fontWeight: ["font-weight"],
};

const FONT_WEIGHTS: ReadonlyMap<string, number> = new Map([
  ["thin", 100],
  ["hairline", 100],
  ["extra-light", 200],
  ["ultra-light", 200],
  ["light", 300],
  ["normal", 400],
  ["regular", 400],
  ["book", 400],
  ["medium", 500],
  ["semi-bold", 600],
  ["demi-bold", 600],
  ["bold", 700],
  ["extra-bold", 800],
  ["ultra-bold", 800],
  ["black", 900],
  ["heavy", 900],
  ["extra-black", 950],
  ["ultra-black", 950],
]);

const PLAIN_FAMILY = /^[A-Za-z0-9_-]+(?: [A-Za-z0-9_-]+)*$/;
const DIMENSION = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem)$/;
const MAX_SCOPES = 16;
const MAX_FAMILIES = 64;

type VarState = {
  owner: CollState;
  id: VarId;
  path: string[];
  typeName: string | undefined;
  kind?: Kind;
  dropped: boolean;
  values: Map<string, unknown>;
  ext: Record<string, unknown>;
  description: unknown;
};

type CollState = {
  /** Group key in the file; undefined for the collection of plain tokens. */
  group: string | undefined;
  name: string;
  modes: Map<string, string>;
  defaultMode: string | undefined;
  tokens: Map<string, VarState>;
};

const pathKey = (path: readonly string[]) => path.join("\u0000");

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const entry of value.slice(0, MAX_IMPORT_MODES)) {
    const name = cleanImportedName(entry);
    if (name) names.push(name);
  }
  return names;
}

function fileModeName(file: DtcgFile): string {
  const base = file.name.split(/[\\/]/).pop() ?? file.name;
  return cleanImportedName(base.replace(/\.[^.]*$/, "")) ?? "Mode 1";
}

/** Registers a mode name in a collection (unique by slug) and returns the name it is known by. */
function registerMode(
  collection: CollState,
  name: string,
  issues: ImportIssue[],
): string | undefined {
  const slug = modeSlug({ id: "", name });
  const known = collection.modes.get(slug);
  if (known !== undefined) return known;
  if (collection.modes.size >= MAX_IMPORT_MODES) {
    issues.push(issue("error", "too_many_items", collection.name, "modes"));
    return undefined;
  }
  collection.modes.set(slug, name);
  return name;
}

function dimension(value: unknown): { px: number; converted: boolean } | undefined {
  let amount: number | undefined;
  let unit: string | undefined;
  if (typeof value === "number") {
    amount = value;
    unit = "px";
  } else if (typeof value === "string") {
    const match = DIMENSION.exec(value.trim());
    if (match) {
      amount = Number(match[1]);
      unit = match[2];
    }
  } else if (isRecord(value) && typeof value.value === "number" && typeof value.unit === "string") {
    amount = value.value;
    unit = value.unit;
  }
  if (amount === undefined || !Number.isFinite(amount)) return undefined;
  if (unit === "px") return { px: amount, converted: false };
  if (unit === "rem") return { px: amount * 16, converted: true };
  return undefined;
}

function fontFamily(value: unknown): string | undefined {
  if (typeof value === "string") return value.length <= MAX_IMPORT_STRING ? value : undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_FAMILIES) return undefined;
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 256) return undefined;
    if (PLAIN_FAMILY.test(entry)) names.push(entry);
    else if (/["'\\<]/.test(entry)) return undefined;
    else names.push(`"${entry}"`);
  }
  return names.join(", ");
}

function fontWeight(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string") return undefined;
  const text = value.trim().toLowerCase();
  const numeric = Number(text);
  if (text !== "" && Number.isFinite(numeric)) return numeric;
  return FONT_WEIGHTS.get(text);
}

/** Literal value of a token for its kind; undefined (reported by the caller) when it does not fit. */
function literal(
  kind: Kind,
  raw: unknown,
  where: string,
  issues: ImportIssue[],
): VariableValue | undefined {
  switch (kind) {
    case "color": {
      const text =
        typeof raw === "string" ? raw.trim() : isRecord(raw) ? dtcgColorToCss(raw) : undefined;
      return text !== undefined && text.length <= MAX_IMPORT_STRING ? text : undefined;
    }
    case "dimension": {
      const parsed = dimension(raw);
      if (parsed?.converted)
        issues.push(issue("warning", "converted_unit", where, "rem to px at 16"));
      return parsed?.px;
    }
    case "number":
      return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
    case "fontWeight":
      return fontWeight(raw);
    case "fontFamily":
      return fontFamily(raw);
    case "string":
      return typeof raw === "string" && raw.length <= MAX_IMPORT_STRING ? raw : undefined;
    case "boolean":
      return typeof raw === "boolean" ? raw : undefined;
  }
}

/** Kind of a token without a (usable) `$type`, guessed from its value. */
function inferKind(raw: unknown): Kind | undefined {
  if (typeof raw === "boolean") return "boolean";
  if (typeof raw === "number") return "number";
  if (isRecord(raw) && "colorSpace" in raw) return "color";
  if (typeof raw === "string") return /^#[0-9a-f]{3,8}$/i.test(raw.trim()) ? "color" : "string";
  return undefined;
}

type Item = { node: Record<string, unknown>; path: string[]; type: string | undefined };

/**
 * Imports DTCG JSON files (see `format.ts` for the representation) into new collections with
 * fresh ids. Files are untrusted: size, depth and node count are limited, groups are walked
 * iteratively, keys that could touch the prototype are rejected, and every value is validated
 * (colors, font families and strings must be safe to emit). Problems never throw: they are
 * returned in `issues` (`error` = item left out, `warning` = imported with a change) together
 * with whatever could be read. Use `planImport` to preview and merge the result into an
 * existing token set.
 */
export function importDtcg(
  files: readonly DtcgFile[],
  options: DtcgImportOptions = {},
): ImportResult {
  const issues: ImportIssue[] = [];
  const empty = { collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} };
  if (files.length === 0) {
    issues.push(issue("error", "invalid_structure", undefined, "no files"));
    return { tokens: empty, issues };
  }
  if (files.length > MAX_IMPORT_FILES) {
    issues.push(issue("error", "too_many_files"));
    return { tokens: empty, issues };
  }

  const collections = new Map<string, CollState>();
  const byGroup = new Map<string, CollState>();
  const plainName = cleanImportedName(options.collectionName) ?? "Imported";
  const plainFallback = (): CollState => {
    let state = collections.get("plain");
    if (!state) {
      state = {
        group: undefined,
        name: plainName,
        modes: new Map(),
        defaultMode: undefined,
        tokens: new Map(),
      };
      collections.set("plain", state);
    }
    return state;
  };

  files.forEach((file) => {
    const root = readJson(file.content, file.name, issues);
    if (!root) return;
    const plainMode =
      files.length > 1 ? fileModeName(file) : (cleanImportedName(options.modeName) ?? "Mode 1");
    const rootType =
      typeof own(root, "$type") === "string" ? (own(root, "$type") as string) : undefined;

    for (const key of Object.keys(root)) {
      if (key.startsWith("$")) continue;
      if (FORBIDDEN_KEYS.has(key)) {
        issues.push(issue("error", "forbidden_key", `${file.name}:${key}`));
        continue;
      }
      const child = root[key];
      if (!isRecord(child)) {
        issues.push(issue("error", "invalid_structure", `${file.name}:${key}`));
        continue;
      }
      const marker = collectionMarker(child);
      let state: CollState;
      let defaultMode: string;
      let start: Item;
      if (marker && !("$value" in child)) {
        const name = cleanImportedName(marker.name) ?? cleanImportedName(key);
        if (!name) {
          issues.push(issue("error", "invalid_name", `${file.name}:${key}`));
          continue;
        }
        let existing = collections.get(`group:${key}`);
        if (!existing) {
          if (collections.size >= MAX_IMPORT_COLLECTIONS) {
            issues.push(issue("error", "too_many_items", file.name, "collections"));
            continue;
          }
          existing = {
            group: key,
            name,
            modes: new Map(),
            defaultMode: undefined,
            tokens: new Map(),
          };
          collections.set(`group:${key}`, existing);
          byGroup.set(key, existing);
        }
        state = existing;
        const modeNames = stringList(marker.modes);
        for (const modeName of modeNames) registerMode(state, modeName, issues);
        const declared = cleanImportedName(marker.defaultMode);
        const chosen = declared ?? modeNames[0] ?? "Mode 1";
        defaultMode = registerMode(state, chosen, issues) ?? chosen;
        state.defaultMode ??= defaultMode;
        start = { node: child, path: [], type: typeOf(child, rootType) };
      } else {
        state = plainFallback();
        defaultMode = registerMode(state, plainMode, issues) ?? plainMode;
        state.defaultMode ??= defaultMode;
        start = { node: { [key]: child }, path: [], type: rootType };
      }
      walk(start, state, defaultMode, file.name, issues);
    }
  });

  const resolveRef = (reference: string[], from: CollState): VarState | undefined => {
    const segments = reference.at(-1) === "$root" ? reference.slice(0, -1) : reference;
    const group = segments[0] === undefined ? undefined : byGroup.get(segments[0]);
    const viaGroup = group?.tokens.get(pathKey(segments.slice(1)));
    return (
      viaGroup ??
      from.tokens.get(pathKey(segments)) ??
      collections.get("plain")?.tokens.get(pathKey(segments))
    );
  };

  const built: Collection[] = [];
  const names = new Set<string>();
  for (const state of collections.values()) {
    const slug = slugify(state.name);
    if (names.has(slug)) {
      issues.push(issue("error", "duplicate_name", state.name));
      continue;
    }
    names.add(slug);
    resolveKinds(state, resolveRef, issues);
  }
  for (const state of collections.values()) {
    if (!names.has(slugify(state.name))) continue;
    const collection = buildCollection(state, resolveRef, issues);
    if (collection) built.push(collection);
  }
  return { tokens: finalizeCollections(built, issues), issues };
}

function typeOf(node: Record<string, unknown>, inherited: string | undefined): string | undefined {
  const own$ = own(node, "$type");
  return typeof own$ === "string" ? own$ : inherited;
}

function collectionMarker(group: Record<string, unknown>): Record<string, unknown> | undefined {
  const ext = own(group, "$extensions");
  const marker = isRecord(ext) ? own(ext, EXT_COLLECTION) : undefined;
  return isRecord(marker) ? marker : undefined;
}

/** Walks a group tree iteratively, recording every token under its collection. */
function walk(
  start: Item,
  state: CollState,
  defaultMode: string,
  file: string,
  issues: ImportIssue[],
) {
  const stack: Item[] = [start];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const keys = Object.keys(item.node).filter((k) => !k.startsWith("$"));
    const children: Item[] = [];
    for (const key of keys) {
      const where = `${file}:${[...item.path, key].join(".")}`;
      if (FORBIDDEN_KEYS.has(key) || key.includes(".") || key.includes("{") || key.includes("}")) {
        issues.push(issue("error", "forbidden_key", where));
        continue;
      }
      const child = item.node[key];
      if (!isRecord(child)) {
        issues.push(issue("error", "invalid_structure", where));
        continue;
      }
      const path = [...item.path, key];
      if (Object.hasOwn(child, "$value")) {
        record(state, path, typeOf(child, item.type), child, defaultMode, where, issues);
      } else {
        children.push({ node: child, path, type: typeOf(child, item.type) });
      }
    }
    const root = own(item.node, "$root");
    if (root !== undefined) {
      const where = `${file}:${item.path.join(".")}.$root`;
      if (isRecord(root) && Object.hasOwn(root, "$value") && item.path.length > 0) {
        record(state, item.path, typeOf(root, item.type), root, defaultMode, where, issues);
      } else {
        issues.push(issue("error", "invalid_structure", where));
      }
    }
    for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]!);
  }
}

function record(
  state: CollState,
  path: string[],
  typeName: string | undefined,
  token: Record<string, unknown>,
  defaultMode: string,
  where: string,
  issues: ImportIssue[],
) {
  const key = pathKey(path);
  let entry = state.tokens.get(key);
  if (!entry) {
    entry = {
      owner: state,
      id: newId<"VarId">(),
      path,
      typeName,
      dropped: false,
      values: new Map(),
      ext: {},
      description: own(token, "$description"),
    };
    state.tokens.set(key, entry);
  } else if (entry.typeName === undefined) {
    entry.typeName = typeName;
  }
  const extensions = own(token, "$extensions");
  if (typeof own(token, "$type") !== "string" && isRecord(extensions)) {
    const settings = own(extensions, EXT_VARIABLE);
    const extType = isRecord(settings) ? own(settings, "type") : undefined;
    if (typeof extType === "string") entry.typeName = extType;
  }
  if (isRecord(extensions)) {
    const settings = own(extensions, EXT_VARIABLE);
    if (isRecord(settings) && Object.keys(entry.ext).length === 0) entry.ext = settings;
    const modes = own(extensions, EXT_MODES);
    if (isRecord(modes)) {
      for (const modeName of Object.keys(modes)) {
        const name = cleanImportedName(modeName);
        const known = name ? registerMode(state, name, issues) : undefined;
        if (known === undefined || FORBIDDEN_KEYS.has(modeName)) {
          issues.push(issue("error", "invalid_name", where, "mode"));
        } else if (!entry.values.has(known)) {
          entry.values.set(known, modes[modeName]);
        }
      }
    }
  }
  const sparse = isRecord(entry.ext) && own(entry.ext, "sparse") === true;
  if (sparse) return;
  if (entry.values.has(defaultMode)) issues.push(issue("warning", "duplicate_name", where));
  else entry.values.set(defaultMode, own(token, "$value"));
}

/** Decides the kind of every token (explicit `$type`, an alias target's, or inferred), dropping the unsupported ones. */
function resolveKinds(
  state: CollState,
  resolveRef: (segments: string[], from: CollState) => VarState | undefined,
  issues: ImportIssue[],
) {
  const firstValue = (v: VarState) => v.values.values().next().value;
  // Follows alias chains without recursion; every alias on the chain gets the kind found at its end.
  const kindOf = (start: VarState): Kind | undefined => {
    const trail: VarState[] = [];
    const seen = new Set<VarState>();
    let result: Kind | undefined;
    let current: VarState | undefined = start;
    while (current !== undefined) {
      if (current.kind !== undefined || current.dropped) {
        result = current.kind;
        break;
      }
      if (seen.has(current)) break;
      seen.add(current);
      if (current.typeName !== undefined) {
        const kind = KINDS.get(current.typeName);
        if (kind) {
          current.kind = kind;
          result = kind;
        } else {
          const where = `${current.owner.name}:${current.path.join(".")}`;
          issues.push(issue("error", "unsupported_type", where, current.typeName.slice(0, 64)));
          current.dropped = true;
        }
        break;
      }
      const raw = firstValue(current);
      const ref = typeof raw === "string" ? aliasPath(raw) : undefined;
      if (!ref) {
        current.kind = inferKind(raw);
        result = current.kind;
        break;
      }
      trail.push(current);
      current = resolveRef(ref, current.owner);
    }
    for (const member of trail) member.kind ??= result;
    return start.kind;
  };
  for (const v of state.tokens.values()) {
    if (kindOf(v) === undefined && !v.dropped) {
      v.dropped = true;
      issues.push(issue("error", "unsupported_value", `${state.name}:${v.path.join(".")}`));
    }
  }
}

function buildCollection(
  state: CollState,
  resolveRef: (segments: string[], from: CollState) => VarState | undefined,
  issues: ImportIssue[],
): Collection | undefined {
  const modeIds = new Map<string, ModeId>();
  const modes = [...state.modes.values()].map((name) => {
    const id = newId<"ModeId">();
    modeIds.set(name, id);
    return { id, name };
  });
  const first = modes[0];
  if (!first) return undefined;
  const variables: Record<string, Variable> = {};
  const used = new Set<string>();
  const names = new Map<VarState, string>();
  for (const v of state.tokens.values()) {
    const where = `${state.name}:${v.path.join(".")}`;
    const kind = v.kind;
    if (v.dropped || kind === undefined) continue;
    const settings = v.ext;
    const name = cleanImportedName(own(settings, "name") ?? v.path.join("/"), true);
    if (!name) {
      issues.push(issue("error", "invalid_name", where));
      v.dropped = true;
      continue;
    }
    if (used.has(slugify(name))) {
      issues.push(issue("error", "duplicate_name", where));
      v.dropped = true;
      continue;
    }
    used.add(slugify(name));
    names.set(v, name);
  }
  for (const v of state.tokens.values()) {
    const kind = v.kind;
    const name = names.get(v);
    if (v.dropped || kind === undefined || name === undefined) continue;
    const where = `${state.name}:${v.path.join(".")}`;
    const values: Variable["values"] = {};
    for (const [modeName, raw] of v.values) {
      const modeId = modeIds.get(modeName);
      if (!modeId) continue;
      const ref = typeof raw === "string" ? aliasPath(raw) : undefined;
      if (ref) {
        const target = resolveRef(ref, state);
        if (!target || target.dropped)
          issues.push(issue("error", "unknown_alias_target", where, raw as string));
        else values[modeId] = { alias: target.id };
        continue;
      }
      const value = literal(kind, raw, where, issues);
      if (value === undefined) issues.push(issue("error", "unsupported_value", where, modeName));
      else values[modeId] = value;
    }
    if (Object.keys(values).length === 0) continue;
    const settings = v.ext;
    const scopeNames = own(settings, "scopes");
    const scopes = Array.isArray(scopeNames)
      ? knownScopes(scopeNames.slice(0, MAX_SCOPES), where, issues)
      : (DEFAULT_SCOPES[kind] ?? []);
    const cssRaw = own(settings, "cssName");
    const cssName = typeof cssRaw === "string" ? normalizeCssNameOverride(cssRaw) : undefined;
    const hidden = own(settings, "hiddenFromPublishing");
    const description =
      typeof v.description === "string" && v.description.length <= MAX_IMPORT_STRING
        ? v.description
        : undefined;
    variables[v.id] = {
      id: v.id,
      name,
      type: VARIABLE_TYPE[kind],
      values,
      ...(scopes.length > 0 ? { scopes } : {}),
      ...(cssName ? { cssName } : {}),
      ...(description ? { description } : {}),
      ...(typeof hidden === "boolean" ? { hiddenFromPublishing: hidden } : {}),
    };
  }
  const defaultMode = state.defaultMode === undefined ? undefined : modeIds.get(state.defaultMode);
  return {
    id: newId<"CollectionId">(),
    name: state.name,
    modes,
    defaultModeId: defaultMode ?? first.id,
    variables,
  };
}
