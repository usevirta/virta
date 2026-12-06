import {
  CollectionId,
  EffectStyle,
  GridStyle,
  MAX_EFFECTS_PER_STYLE,
  Mode,
  ModeId,
  TextStyle,
  Variable,
  sortEffects,
  type Collection,
  type ProjectDocAccessor,
  type StyleId,
  type TokenSet,
  type VarId,
} from "@virta/schema";
import { z } from "zod";
import { analyzeAliases, indexVariables, isAlias, type TokenIssue } from "./values";

/*
 * Reading a token set merged from several peers. Every entry is validated on its own, so one
 * invalid entry is reported and left out instead of failing the whole set, and the rules that
 * local operations check but concurrent edits can break are restored deterministically.
 */

const CollectionShell = z.object({
  id: CollectionId,
  name: z.string(),
  modes: z.array(z.unknown()),
  defaultModeId: z.unknown(),
  variables: z.record(z.string(), z.unknown()),
});

const Entries = z.record(z.string(), z.unknown());

export type ReadTokens = { tokens: TokenSet; issues: TokenIssue[] };

function entriesOf(raw: unknown, key: string, issues: TokenIssue[]): [string, unknown][] {
  const value =
    typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)[key] : undefined;
  const parsed = Entries.safeParse(value ?? {});
  if (parsed.success) return Object.entries(parsed.data);
  issues.push({ code: "invalid_entry", path: [key] });
  return [];
}

/**
 * Keeps the first `MAX_EFFECTS_PER_STYLE` effects (in display order) of every effect style and
 * reports the styles that had more, so a peer cannot make one style arbitrarily expensive.
 */
function capEffects(raw: unknown, issues: TokenIssue[]): unknown {
  const styles = Entries.safeParse(isObject(raw) ? raw.effectStyles : undefined);
  if (!styles.success) return raw;
  const capped: Record<string, unknown> = {};
  for (const [id, style] of Object.entries(styles.data)) {
    const effects: unknown = isObject(style) ? style.effects : undefined;
    if (!isObject(style) || !Array.isArray(effects) || effects.length <= MAX_EFFECTS_PER_STYLE) {
      capped[id] = style;
      continue;
    }
    issues.push({
      code: "too_many_effects",
      style: id as StyleId,
      dropped: effects.length - MAX_EFFECTS_PER_STYLE,
    });
    capped[id] = {
      ...style,
      effects: sortEffects(effects as unknown[]).slice(0, MAX_EFFECTS_PER_STYLE),
    };
  }
  return { ...(raw as Record<string, unknown>), effectStyles: capped };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEntries<T extends { id: string }>(
  raw: unknown,
  key: string,
  schema: z.ZodType<T>,
  issues: TokenIssue[],
  path: string[] = [key],
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, entry] of entriesOf(raw, key, issues)) {
    const parsed = schema.safeParse(entry);
    if (parsed.success && parsed.data.id === id) out[id] = parsed.data;
    else issues.push({ code: "invalid_entry", path: [...path, id] });
  }
  return out;
}

const SYNTHETIC_MODE_NAME = "Mode 1";

/** Id of the mode synthesized for a collection left without modes: the collection id, so every peer derives the same one. */
function syntheticModeId(collectionId: CollectionId): ModeId {
  return collectionId as string as ModeId;
}

function normalizeCollection(
  id: string,
  raw: unknown,
  issues: TokenIssue[],
): Collection | undefined {
  const shell = CollectionShell.safeParse(raw);
  if (!shell.success || shell.data.id !== id) {
    issues.push({ code: "invalid_entry", path: ["collections", id] });
    return undefined;
  }
  const modes: Mode[] = [];
  shell.data.modes.forEach((entry, position) => {
    const mode = Mode.safeParse(entry);
    if (!mode.success) {
      issues.push({ code: "invalid_entry", path: ["collections", id, "modes", String(position)] });
    } else if (!modes.some((m) => m.id === mode.data.id)) {
      modes.push(mode.data);
    }
  });
  const synthesize = modes.length === 0;
  if (synthesize) {
    const mode: Mode = { id: syntheticModeId(shell.data.id), name: SYNTHETIC_MODE_NAME };
    modes.push(mode);
    issues.push({ code: "collection_without_modes", collection: shell.data.id, mode: mode.id });
  }
  const first = modes[0]!;
  const stored = ModeId.safeParse(shell.data.defaultModeId);
  let defaultModeId = first.id;
  if (stored.success && modes.some((m) => m.id === stored.data)) {
    defaultModeId = stored.data;
  } else if (!synthesize) {
    issues.push({ code: "missing_default_mode", collection: shell.data.id, mode: first.id });
  }
  return {
    id: shell.data.id,
    name: shell.data.name,
    modes,
    defaultModeId,
    variables: parseEntries(shell.data, "variables", Variable, issues, [
      "collections",
      id,
      "variables",
    ]),
  };
}

/**
 * Removes, until none is left, the alias values that close a cycle some mode selection can
 * realize (concurrent `setAlias` calls can create one), and reports each cycle once. Every
 * member of a cycle loses its aliases to the other members, so the result does not depend on
 * which peer wrote which alias.
 */
function breakAliasCycles(tokens: TokenSet, issues: TokenIssue[]) {
  const reported = new Set<string>();
  for (;;) {
    const index = indexVariables(tokens);
    const cycles = analyzeAliases(index).issues.flatMap((issue) =>
      issue.code === "alias_cycle" ? [issue.variables] : [],
    );
    if (cycles.length === 0) return;
    for (const cycle of cycles) {
      const key = [...cycle].sort().join(",");
      if (!reported.has(key)) {
        reported.add(key);
        issues.push({ code: "alias_cycle", variables: cycle });
      }
      const members = new Set<VarId>(cycle);
      for (const member of cycle) {
        const values = index.get(member)?.variable.values ?? {};
        for (const [modeId, value] of Object.entries(values)) {
          if (isAlias(value) && members.has(value.alias)) delete values[modeId as ModeId];
        }
      }
    }
  }
}

/** Variables that were part of an alias cycle broken by `normalizeTokenSet`. */
export function cyclicVariables(issues: readonly TokenIssue[]): Set<VarId> {
  return new Set(issues.flatMap((issue) => (issue.code === "alias_cycle" ? issue.variables : [])));
}

/**
 * Validated, normalized copy of a stored token set, the same for every peer holding the same
 * content. Invalid entries (collections, modes, variables, styles) are left out and reported as
 * `invalid_entry`; duplicate mode ids keep their first occurrence. Every collection has at least
 * one mode and a live default mode: a missing default becomes the first remaining mode, and a
 * collection whose modes were all deleted concurrently gets a synthesized `Mode 1` (id = the
 * collection id) that the next write persists. Alias cycles are broken (see `breakAliasCycles`),
 * so the alias graph of the result is acyclic in every mode selection; `breakCycles: false` keeps
 * the stored aliases (to find every reference to a variable).
 */
export function normalizeTokenSet(
  raw: unknown,
  options: { breakCycles?: boolean } = {},
): ReadTokens {
  const issues: TokenIssue[] = [];
  const collections: Record<string, Collection> = {};
  for (const [id, entry] of entriesOf(raw, "collections", issues)) {
    const collection = normalizeCollection(id, entry, issues);
    if (collection) collections[id] = collection;
  }
  const tokens: TokenSet = {
    collections,
    textStyles: parseEntries(raw, "textStyles", TextStyle, issues),
    effectStyles: parseEntries(capEffects(raw, issues), "effectStyles", EffectStyle, issues),
    gridStyles: parseEntries(raw, "gridStyles", GridStyle, issues),
  };
  if (options.breakCycles !== false) breakAliasCycles(tokens, issues);
  return { tokens, issues };
}

/** Normalized token set of a project document (see `normalizeTokenSet`). */
export function readTokenSet(
  project: Pick<ProjectDocAccessor, "tokens">,
  options: { breakCycles?: boolean } = {},
): ReadTokens {
  return normalizeTokenSet(project.tokens.toJSON(), options);
}
