import {
  VariableScope,
  type Collection,
  type TokenSet,
  type Variable,
  type VarId,
} from "@virta/schema";
import { slugify } from "./names";
import { normalizeTokenSet } from "./normalize";
import { formatLiteral, indexVariables, isAlias } from "./values";

/*
 * Pieces shared by the token importers (DTCG, Figma): limits for untrusted input, the issue
 * report, and the final validation of the imported collections. Importers never throw on bad
 * input: they report issues and return what could be read.
 */

/** Largest accepted file text, in UTF-16 code units. */
export const MAX_IMPORT_CHARS = 5_000_000;
/** Deepest accepted nesting of objects and arrays. */
export const MAX_IMPORT_DEPTH = 32;
/** Most objects, arrays and values visited in one file. */
export const MAX_IMPORT_NODES = 200_000;
/** Most files in one import. */
export const MAX_IMPORT_FILES = 64;
export const MAX_IMPORT_COLLECTIONS = 100;
export const MAX_IMPORT_MODES = 64;
/** Longest accepted name (a variable path, a collection or a mode). */
export const MAX_IMPORT_NAME = 256;
/** Longest accepted string value. */
export const MAX_IMPORT_STRING = 4096;

export type ImportIssueCode =
  | "invalid_json"
  | "file_too_large"
  | "too_deep"
  | "too_many_nodes"
  | "too_many_files"
  | "too_many_items"
  | "invalid_structure"
  | "invalid_name"
  | "forbidden_key"
  | "duplicate_name"
  | "path_conflict"
  | "unsupported_type"
  | "unsupported_value"
  | "unsupported_item"
  | "unknown_scope"
  | "unknown_mode"
  | "converted_unit"
  | "unknown_alias_target"
  | "alias_type_mismatch"
  | "alias_cycle"
  | "type_mismatch"
  | "unsafe_value"
  | "no_values"
  | "invalid_entry";

/** `error`: the item (or the whole file) was left out. `warning`: imported with a change or a loss. */
export type ImportIssue = {
  severity: "error" | "warning";
  code: ImportIssueCode;
  /** Where in the source the problem is (token path, collection, mode, file name). */
  path?: string;
  detail?: string;
};

export type ImportResult = { tokens: TokenSet; issues: ImportIssue[] };

export function issue(
  severity: ImportIssue["severity"],
  code: ImportIssueCode,
  path?: string,
  detail?: string,
): ImportIssue {
  return {
    severity,
    code,
    ...(path === undefined ? {} : { path }),
    ...(detail === undefined ? {} : { detail }),
  };
}

export function hasErrors(issues: readonly ImportIssue[]): boolean {
  return issues.some((i) => i.severity === "error");
}

/** Own keys that must never be read or written as object properties. */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Own value of a key, never reaching the prototype chain. */
export function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Parses file content: text is JSON (size checked first), anything else is taken as already
 * parsed. Nesting depth and node count are measured iteratively, so a hostile file can neither
 * overflow the stack nor make the importer walk an unbounded structure.
 */
export function readJson(
  content: unknown,
  name: string,
  issues: ImportIssue[],
): Record<string, unknown> | undefined {
  let value = content;
  if (typeof content === "string") {
    if (content.length > MAX_IMPORT_CHARS) {
      issues.push(issue("error", "file_too_large", name));
      return undefined;
    }
    try {
      value = JSON.parse(content);
    } catch {
      issues.push(issue("error", "invalid_json", name));
      return undefined;
    }
  }
  if (!isRecord(value)) {
    issues.push(issue("error", "invalid_structure", name, "expected a JSON object"));
    return undefined;
  }
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 1 }];
  let nodes = 0;
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    nodes += 1;
    if (nodes > MAX_IMPORT_NODES) {
      issues.push(issue("error", "too_many_nodes", name));
      return undefined;
    }
    if (item.depth > MAX_IMPORT_DEPTH) {
      issues.push(issue("error", "too_deep", name));
      return undefined;
    }
    if (typeof item.value !== "object" || item.value === null) continue;
    for (const child of Object.values(item.value)) {
      stack.push({ value: child, depth: item.depth + 1 });
    }
  }
  return value;
}

/** Trimmed name when it is usable as a collection, mode or variable name, undefined otherwise. */
export function cleanImportedName(name: unknown, hierarchical = false): string | undefined {
  if (typeof name !== "string") return undefined;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_IMPORT_NAME) return undefined;
  if (slugify(trimmed).length === 0) return undefined;
  if (hierarchical && trimmed.split("/").some((segment) => segment.trim().length === 0)) {
    return undefined;
  }
  return trimmed;
}

/** Scopes of the Virta model among the given names; the others are reported and dropped. */
export function knownScopes(
  names: readonly unknown[],
  path: string,
  issues: ImportIssue[],
): VariableScope[] {
  const scopes: VariableScope[] = [];
  for (const name of names) {
    const parsed = VariableScope.safeParse(name);
    if (!parsed.success) {
      const detail = typeof name === "string" ? name.slice(0, 64) : undefined;
      issues.push(issue("warning", "unknown_scope", path, detail));
    } else if (!scopes.includes(parsed.data)) {
      scopes.push(parsed.data);
    }
  }
  return scopes;
}

/**
 * Final validation of imported collections: values that cannot be emitted safely, aliases to
 * missing variables or to a variable of another type, and alias cycles are reported and removed;
 * variables left without any value are dropped, and so are the aliases that pointed at them
 * (repeated until nothing changes). The result goes through `normalizeTokenSet`, so every entry
 * is schema-valid.
 */
export function finalizeCollections(collections: Collection[], issues: ImportIssue[]): TokenSet {
  const set: TokenSet = { collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} };
  for (const collection of collections) set.collections[collection.id] = collection;
  settle(set, issues);
  const normalized = normalizeTokenSet(set);
  const index = indexVariables(set);
  for (const entry of normalized.issues) {
    if (entry.code === "alias_cycle") {
      const names = entry.variables.map((id) => index.get(id)?.variable.name ?? id);
      issues.push(issue("error", "alias_cycle", undefined, names.join(", ")));
    } else if (entry.code === "invalid_entry") {
      issues.push(issue("error", "invalid_entry", entry.path.join("/")));
    }
  }
  // Variables that lost every value to a broken cycle are already reported by `alias_cycle`.
  settle(normalized.tokens, issues, false);
  return normalized.tokens;
}

/** Prunes invalid values and variables left empty, and the aliases to them, until stable. */
function settle(set: TokenSet, issues: ImportIssue[], reportEmpty = true) {
  for (let changed = true; changed;) {
    changed = false;
    const index = indexVariables(set);
    for (const collection of Object.values(set.collections)) {
      for (const variable of Object.values(collection.variables)) {
        const removed = pruneValues(variable, collection, index, issues);
        if (Object.keys(variable.values).length === 0) {
          if (reportEmpty)
            issues.push(issue("error", "no_values", `${collection.name}/${variable.name}`));
          delete collection.variables[variable.id];
          changed = true;
        } else if (removed) {
          changed = true;
        }
      }
    }
  }
}

function pruneValues(
  variable: Variable,
  collection: Collection,
  index: ReadonlyMap<VarId, { variable: Variable }>,
  issues: ImportIssue[],
): boolean {
  const where = `${collection.name}/${variable.name}`;
  let removed = false;
  for (const [modeId, value] of Object.entries(variable.values)) {
    if (isAlias(value)) {
      const target = index.get(value.alias)?.variable;
      if (!target) issues.push(issue("error", "unknown_alias_target", where));
      else if (target.type !== variable.type)
        issues.push(issue("error", "alias_type_mismatch", where));
      else continue;
    } else if (formatLiteral(variable, value) !== undefined) {
      continue;
    } else {
      issues.push(issue("error", "unsafe_value", where));
    }
    delete (variable.values as Record<string, unknown>)[modeId];
    removed = true;
  }
  return removed;
}
