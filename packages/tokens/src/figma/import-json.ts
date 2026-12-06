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
import { z } from "zod";
import {
  cleanImportedName,
  FORBIDDEN_KEYS,
  finalizeCollections,
  issue,
  MAX_IMPORT_COLLECTIONS,
  MAX_IMPORT_MODES,
  MAX_IMPORT_STRING,
  readJson,
  type ImportIssue,
  type ImportResult,
} from "../import-shared";
import { modeSlug, slugify } from "../names";
import { isSafeColor } from "../values";

/*
 * Figma variables import. The canonical input is the response of
 * `GET /v1/files/:key/variables/local` (`{ meta: { variableCollections, variables } }`); the
 * same object without the `meta` wrapper (as most plugin exports write it) is accepted too.
 * Anything else a plugin might write is not guessed: it is reported as an invalid structure.
 */

const FigmaColor = z.object({
  r: z.number(),
  g: z.number(),
  b: z.number(),
  a: z.number().optional(),
});
const FigmaAlias = z.object({ type: z.literal("VARIABLE_ALIAS"), id: z.string() });

const FigmaMode = z.object({ modeId: z.string(), name: z.string() });
const FigmaCollection = z.object({
  id: z.string(),
  name: z.string(),
  modes: z.array(FigmaMode),
  defaultModeId: z.string(),
  remote: z.boolean().optional(),
  hiddenFromPublishing: z.boolean().optional(),
});
const FigmaVariable = z.object({
  id: z.string(),
  name: z.string(),
  variableCollectionId: z.string(),
  resolvedType: z.string(),
  valuesByMode: z.record(z.string(), z.unknown()),
  remote: z.boolean().optional(),
  description: z.string().optional(),
  hiddenFromPublishing: z.boolean().optional(),
  scopes: z.array(z.string()).optional(),
  deletedButReferenced: z.boolean().optional(),
});

const Payload = z.object({
  variableCollections: z.record(z.string(), z.unknown()),
  variables: z.record(z.string(), z.unknown()),
});

const TYPES: ReadonlyMap<string, VariableType> = new Map([
  ["COLOR", "color"],
  ["FLOAT", "number"],
  ["STRING", "string"],
  ["BOOLEAN", "boolean"],
]);

/** Figma scope to Virta scopes; `[]` means "no restriction". Scopes not listed here are unknown. */
const SCOPES: ReadonlyMap<string, readonly VariableScope[] | null> = new Map([
  ["ALL_SCOPES", []],
  ["CORNER_RADIUS", ["radius"]],
  ["WIDTH_HEIGHT", ["size"]],
  ["GAP", ["gap"]],
  ["ALL_FILLS", ["fill"]],
  ["FRAME_FILL", ["fill"]],
  ["SHAPE_FILL", ["fill"]],
  ["TEXT_FILL", ["text"]],
  ["STROKE_COLOR", ["stroke"]],
  ["EFFECT_COLOR", ["effect"]],
  ["EFFECT_FLOAT", ["effect"]],
  ["OPACITY", ["opacity"]],
  ["FONT_FAMILY", ["font-family"]],
  ["FONT_WEIGHT", ["font-weight"]],
  ["FONT_SIZE", ["size"]],
  ["LINE_HEIGHT", ["size"]],
  ["LETTER_SPACING", ["size"]],
  ["PARAGRAPH_SPACING", ["size"]],
  ["PARAGRAPH_INDENT", ["size"]],
  ["STROKE_FLOAT", ["size"]],
  // Known to Figma, nothing in Virta to bind them to.
  ["TEXT_CONTENT", null],
  ["FONT_STYLE", null],
  ["FONT_VARIATIONS", null],
]);

function channel(value: number): string {
  return Math.round(Math.min(1, Math.max(0, value)) * 255)
    .toString(16)
    .padStart(2, "0");
}

function hexOf(color: z.infer<typeof FigmaColor>): string {
  const alpha = color.a ?? 1;
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}${alpha < 1 ? channel(alpha) : ""}`;
}

function mapScopes(names: readonly string[], path: string, issues: ImportIssue[]): VariableScope[] {
  const scopes: VariableScope[] = [];
  for (const name of names) {
    const mapped = SCOPES.get(name);
    if (mapped === undefined || mapped === null) {
      issues.push(issue("warning", "unknown_scope", path, name.slice(0, 64)));
      continue;
    }
    for (const scope of mapped) if (!scopes.includes(scope)) scopes.push(scope);
  }
  return scopes;
}

function figmaPayload(root: Record<string, unknown>) {
  const meta = Object.hasOwn(root, "meta") ? root.meta : root;
  if (Object.hasOwn(root, "error") && root.error === true) return undefined;
  const parsed = Payload.safeParse(meta);
  return parsed.success ? parsed.data : undefined;
}

type Prepared = {
  figma: z.infer<typeof FigmaVariable>;
  type: VariableType;
  id: VarId;
  name: string;
};

/**
 * Imports Figma variables (see the header of this file for the accepted shapes) into new
 * collections with fresh ids. Collections become collections, Figma modes become modes (the
 * default mode is kept), variables keep their `/` names, types map COLOR to color, FLOAT to
 * number, STRING to string and BOOLEAN to boolean, colors are converted from 0 to 1 RGBA to hex
 * (with an alpha byte when translucent), aliases follow the variable ids, scopes map to Virta
 * scopes (unknown ones are dropped with a warning), `hiddenFromPublishing` and descriptions are
 * kept. Remote variables and collections, deleted ones, unsupported types and aliases to
 * variables outside the file are reported and left out. Input is untrusted: it is size and
 * depth limited, walked iteratively, and nothing is written to objects by key.
 */
export function importFigmaVariables(
  content: unknown,
  name = "figma-variables.json",
): ImportResult {
  const issues: ImportIssue[] = [];
  const empty = { collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} };
  const root = readJson(content, name, issues);
  if (!root) return { tokens: empty, issues };
  const payload = figmaPayload(root);
  if (!payload) {
    issues.push(
      issue("error", "invalid_structure", name, "expected variableCollections and variables"),
    );
    return { tokens: empty, issues };
  }

  const prepared: Prepared[] = [];
  const byFigmaId = new Map<string, Prepared>();
  const collections = new Map<
    string,
    {
      source: z.infer<typeof FigmaCollection>;
      collection: Collection;
      modeIds: Map<string, ModeId>;
    }
  >();

  for (const [key, raw] of Object.entries(payload.variableCollections)) {
    if (FORBIDDEN_KEYS.has(key)) {
      issues.push(issue("error", "forbidden_key", key));
      continue;
    }
    const parsed = FigmaCollection.safeParse(raw);
    const collectionName = parsed.success ? cleanImportedName(parsed.data.name) : undefined;
    if (!parsed.success || !collectionName) {
      issues.push(issue("error", "invalid_entry", `collection ${key}`));
      continue;
    }
    const source = parsed.data;
    if (source.remote) {
      issues.push(issue("warning", "unsupported_item", collectionName, "remote collection"));
      continue;
    }
    if (collections.size >= MAX_IMPORT_COLLECTIONS) {
      issues.push(issue("error", "too_many_items", collectionName, "collections"));
      break;
    }
    if (
      [...collections.values()].some((c) => slugify(c.collection.name) === slugify(collectionName))
    ) {
      issues.push(issue("error", "duplicate_name", collectionName));
      continue;
    }
    const modeIds = new Map<string, ModeId>();
    const modes: Collection["modes"] = [];
    const slugs = new Set<string>();
    for (const mode of source.modes.slice(0, MAX_IMPORT_MODES)) {
      const modeName = cleanImportedName(mode.name);
      if (!modeName || modeIds.has(mode.modeId)) {
        issues.push(issue("error", "invalid_name", collectionName, "mode"));
        continue;
      }
      let unique = modeName;
      for (let n = 2; slugs.has(modeSlug({ id: "", name: unique })); n += 1)
        unique = `${modeName} ${n}`;
      slugs.add(modeSlug({ id: "", name: unique }));
      const id = newId<"ModeId">();
      modeIds.set(mode.modeId, id);
      modes.push({ id, name: unique });
    }
    if (source.modes.length > MAX_IMPORT_MODES) {
      issues.push(issue("error", "too_many_items", collectionName, "modes"));
    }
    const first = modes[0];
    if (!first) {
      issues.push(issue("error", "invalid_entry", collectionName, "no modes"));
      continue;
    }
    const defaultModeId = modeIds.get(source.defaultModeId) ?? first.id;
    collections.set(source.id, {
      source,
      collection: {
        id: newId<"CollectionId">(),
        name: collectionName,
        modes,
        defaultModeId,
        variables: {},
      },
      modeIds,
    });
  }

  const used = new Map<string, Set<string>>();
  for (const [key, raw] of Object.entries(payload.variables)) {
    if (FORBIDDEN_KEYS.has(key)) {
      issues.push(issue("error", "forbidden_key", key));
      continue;
    }
    const parsed = FigmaVariable.safeParse(raw);
    if (!parsed.success) {
      issues.push(issue("error", "invalid_entry", `variable ${key}`));
      continue;
    }
    const figma = parsed.data;
    const owner = collections.get(figma.variableCollectionId);
    if (!owner) {
      if (!figma.remote)
        issues.push(issue("error", "invalid_entry", figma.name, "unknown collection"));
      else issues.push(issue("warning", "unsupported_item", figma.name, "remote variable"));
      continue;
    }
    const where = `${owner.collection.name}/${figma.name}`;
    if (figma.remote || figma.deletedButReferenced) {
      issues.push(
        issue(
          "warning",
          "unsupported_item",
          where,
          figma.remote ? "remote variable" : "deleted variable",
        ),
      );
      continue;
    }
    const type = TYPES.get(figma.resolvedType);
    if (!type) {
      issues.push(issue("error", "unsupported_type", where, figma.resolvedType.slice(0, 64)));
      continue;
    }
    const variableName = cleanImportedName(figma.name, true);
    if (!variableName) {
      issues.push(issue("error", "invalid_name", where));
      continue;
    }
    const taken = used.get(owner.collection.id) ?? new Set<string>();
    used.set(owner.collection.id, taken);
    if (taken.has(slugify(variableName))) {
      issues.push(issue("error", "duplicate_name", where));
      continue;
    }
    taken.add(slugify(variableName));
    const entry: Prepared = { figma, type, id: newId<"VarId">(), name: variableName };
    prepared.push(entry);
    byFigmaId.set(figma.id, entry);
  }

  for (const entry of prepared) {
    const { figma, type } = entry;
    const owner = collections.get(figma.variableCollectionId)!;
    const where = `${owner.collection.name}/${entry.name}`;
    const values: Variable["values"] = {};
    for (const [figmaMode, raw] of Object.entries(figma.valuesByMode)) {
      const modeId = owner.modeIds.get(figmaMode);
      if (!modeId || FORBIDDEN_KEYS.has(figmaMode)) {
        issues.push(issue("warning", "unknown_mode", where, figmaMode.slice(0, 64)));
        continue;
      }
      const alias = FigmaAlias.safeParse(raw);
      if (alias.success) {
        const target = byFigmaId.get(alias.data.id);
        if (target) values[modeId] = { alias: target.id };
        else issues.push(issue("error", "unknown_alias_target", where, alias.data.id.slice(0, 64)));
        continue;
      }
      const value = literal(type, raw);
      if (value === undefined) issues.push(issue("error", "unsupported_value", where, figmaMode));
      else values[modeId] = value;
    }
    if (Object.keys(values).length === 0) continue;
    const scopes = mapScopes(figma.scopes ?? [], where, issues);
    const hidden =
      figma.hiddenFromPublishing === true || owner.source.hiddenFromPublishing === true;
    const description =
      figma.description && figma.description.length <= MAX_IMPORT_STRING
        ? figma.description
        : undefined;
    owner.collection.variables[entry.id] = {
      id: entry.id,
      name: entry.name,
      type,
      values,
      ...(scopes.length > 0 ? { scopes } : {}),
      ...(description ? { description } : {}),
      ...(hidden ? { hiddenFromPublishing: true } : {}),
    };
  }

  const built = [...collections.values()].map((c) => c.collection);
  return { tokens: finalizeCollections(built, issues), issues };
}

function literal(type: VariableType, raw: unknown): VariableValue | undefined {
  switch (type) {
    case "color": {
      const color = FigmaColor.safeParse(raw);
      if (color.success) return hexOf(color.data);
      return typeof raw === "string" && isSafeColor(raw) ? raw.trim() : undefined;
    }
    case "number":
      return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
    case "string":
      return typeof raw === "string" && raw.length <= MAX_IMPORT_STRING ? raw : undefined;
    case "boolean":
      return typeof raw === "boolean" ? raw : undefined;
  }
}
