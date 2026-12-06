import { cyclicVariables, normalizeTokenSet } from "../normalize";
import { analyzeAliases, indexVariables, isAlias, numberUnit, type TokenIssue } from "../values";
import { cssToDtcgColor } from "./color";
import { dtcgKey, EXT_COLLECTION, EXT_MODES, EXT_VARIABLE } from "./format";
import type { Collection, ModeId, TokenSet, Variable, VarId } from "@virta/schema";

export type DtcgExportIssue =
  | TokenIssue
  /** Two variables map to the same DTCG path; the later one is left out. */
  | { code: "path_conflict"; variable: VarId }
  /** A mode value aliases a variable that is not exported; the value is left out. */
  | { code: "unresolved_alias"; variable: VarId }
  /** The variable has no DTCG type (`string`, `boolean`, or a color that cannot be converted): it is written without `$type` and tagged in `$extensions["com.virta"].type`. */
  | { code: "non_standard_type"; variable: VarId; type: "string" | "boolean" | "color" }
  /** The variable has no default mode value: `$value` carries another mode and `sparse` is set in the extension. */
  | { code: "sparse_default"; variable: VarId };

export type DtcgExport = {
  /** Plain JSON object (nodes have no prototype), ready for `JSON.stringify`. */
  document: Record<string, unknown>;
  issues: DtcgExportIssue[];
};

type Node = Record<string, unknown>;
type Literal = string | number | boolean;

function node(): Node {
  return Object.create(null) as Node;
}

/** Keeps the names of a list unique by appending ` (n)`. */
function uniqueNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    for (let n = 2; used.has(candidate); n += 1) candidate = `${name} (${n})`;
    used.add(candidate);
    return candidate;
  });
}

/** DTCG type of a variable, or undefined when DTCG has none for it (`string`, `boolean`). */
function dtcgType(variable: Variable): string | undefined {
  const scopes = variable.scopes ?? [];
  switch (variable.type) {
    case "color":
      return "color";
    case "boolean":
      return undefined;
    case "string":
      return scopes.includes("font-family") ? "fontFamily" : undefined;
    case "number":
      if (scopes.includes("font-weight")) return "fontWeight";
      return numberUnit(variable) === "px" ? "dimension" : "number";
  }
}

type Placed = {
  collection: Collection;
  variable: Variable;
  leaf: Node;
  parent: Node;
  key: string;
  path: string[];
};

/**
 * Exports a token set as one DTCG 2025.10 document (see `format.ts` for the representation).
 * Every collection becomes a top-level group, variables are nested by their `/` path, colors are
 * color objects, lengths are `{ value, unit }`, aliases are `{collection.path.to.token}`. A
 * variable whose name is also the prefix of another one (`brand` and `brand/primary`) is written
 * as the `$root` token of the group. Variables in an alias cycle or aliasing a missing variable
 * are left out and reported, like the CSS generation does. Text, effect and grid styles are not
 * part of the export.
 */
export function exportDtcg(input: TokenSet): DtcgExport {
  const { tokens, issues: tokenIssues } = normalizeTokenSet(input);
  const issues: DtcgExportIssue[] = [...tokenIssues];
  const index = indexVariables(tokens);
  const aliases = analyzeAliases(index, cyclicVariables(tokenIssues));
  issues.push(...aliases.issues);

  const collections = Object.values(tokens.collections).sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const names = uniqueNames(collections.map((c) => c.name));
  const groupKeys = uniqueNames(names.map((name) => dtcgKey(name)));

  const document = node();
  const paths = new Map<VarId, string[]>();
  const placed: Placed[] = [];
  const byLeaf = new Map<Node, Placed>();

  collections.forEach((collection, position) => {
    const group = node();
    document[groupKeys[position]!] = group;
    const modeNames = uniqueNames(collection.modes.map((m) => m.name));
    group.$extensions = {
      [EXT_COLLECTION]: {
        name: collection.name,
        modes: modeNames,
        defaultMode:
          modeNames[collection.modes.findIndex((m) => m.id === collection.defaultModeId)],
      },
    };
    const variables = Object.values(collection.variables).sort(
      (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
    for (const variable of variables) {
      if (aliases.broken.has(variable.id)) continue;
      if (Object.keys(variable.values).length === 0) continue;
      const segments = variable.name.split("/").map(dtcgKey);
      const path = [groupKeys[position]!, ...segments];
      let parent = group;
      let ok = true;
      for (const segment of segments.slice(0, -1)) {
        const child = parent[segment];
        if (child === undefined) {
          const created = node();
          parent[segment] = created;
          parent = created;
        } else if (byLeaf.has(child as Node)) {
          // The token becomes the `$root` of a new group that also holds the nested tokens.
          const existing = byLeaf.get(child as Node);
          const wrapper = node();
          wrapper.$root = child;
          parent[segment] = wrapper;
          if (existing) {
            existing.parent = wrapper;
            existing.key = "$root";
            paths.get(existing.variable.id)?.push("$root");
          }
          parent = wrapper;
        } else {
          parent = child as Node;
        }
      }
      const last = segments[segments.length - 1]!;
      const leaf = node();
      const existing = parent[last];
      let key = last;
      if (existing === undefined) {
        parent[last] = leaf;
      } else if (!byLeaf.has(existing as Node) && (existing as Node).$root === undefined) {
        (existing as Node).$root = leaf;
        parent = existing as Node;
        key = "$root";
        path.push("$root");
      } else {
        ok = false;
      }
      if (!ok) {
        issues.push({ code: "path_conflict", variable: variable.id });
        continue;
      }
      paths.set(variable.id, path);
      const record: Placed = { collection, variable, leaf, parent, key, path };
      placed.push(record);
      byLeaf.set(leaf, record);
    }
  });

  for (const record of placed) {
    const { collection, variable, leaf } = record;
    const type = dtcgType(variable);
    const modeNames = uniqueNames(collection.modes.map((m) => m.name));

    // A color is a DTCG color only when every literal converts; otherwise the whole variable is Virta-only.
    let colors = type === "color";
    if (colors) {
      for (const value of Object.values(variable.values)) {
        if (!isAlias(value) && cssToDtcgColor(String(value)) === undefined) colors = false;
      }
    }
    const standard = type !== undefined && (type !== "color" || colors);
    const encode = (value: Variable["values"][ModeId]): unknown => {
      if (isAlias(value)) {
        const path = paths.get(value.alias);
        if (!path) {
          issues.push({ code: "unresolved_alias", variable: variable.id });
          return undefined;
        }
        return `{${path.join(".")}}`;
      }
      if (!standard) return value satisfies Literal;
      if (type === "color") return cssToDtcgColor(String(value));
      if (type === "dimension") return { value, unit: "px" };
      return value;
    };

    const ordered = [
      ...collection.modes.filter((m) => m.id === collection.defaultModeId),
      ...collection.modes.filter((m) => m.id !== collection.defaultModeId),
    ];
    const encoded = ordered.flatMap((mode) => {
      const raw = variable.values[mode.id];
      const value = raw === undefined ? undefined : encode(raw);
      return value === undefined ? [] : [{ mode, value }];
    });
    const first = encoded[0];
    if (!first) {
      delete record.parent[record.key];
      continue;
    }
    const sparse = first.mode.id !== collection.defaultModeId;
    if (sparse) issues.push({ code: "sparse_default", variable: variable.id });
    if (standard) leaf.$type = type;
    leaf.$value = first.value;
    if (variable.description) leaf.$description = variable.description;
    const modes = node();
    for (const { mode, value } of encoded) {
      if (mode.id === collection.defaultModeId) continue;
      modes[modeNames[collection.modes.indexOf(mode)]!] = value;
    }
    const extensions = node();
    if (Object.keys(modes).length > 0) extensions[EXT_MODES] = modes;
    const settings = node();
    const defaultPath = variable.name.split("/").map(dtcgKey).join("/");
    if (defaultPath !== variable.name) settings.name = variable.name;
    if (!standard) {
      const nonStandard = variable.type === "number" ? undefined : variable.type;
      if (nonStandard === "string" || nonStandard === "boolean" || nonStandard === "color") {
        settings.type = nonStandard;
        issues.push({ code: "non_standard_type", variable: variable.id, type: nonStandard });
      }
    }
    if (sparse) settings.sparse = true;
    if (variable.scopes?.length) settings.scopes = [...variable.scopes];
    if (variable.cssName !== undefined) settings.cssName = variable.cssName;
    if (variable.hiddenFromPublishing !== undefined) {
      settings.hiddenFromPublishing = variable.hiddenFromPublishing;
    }
    if (Object.keys(settings).length > 0) extensions[EXT_VARIABLE] = settings;
    if (Object.keys(extensions).length > 0) leaf.$extensions = extensions;
  }
  return { document, issues };
}
