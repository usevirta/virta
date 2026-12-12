import { z } from "zod";
import { Board } from "./board";
import { BoardId, ImportId, PageId, SnapshotId } from "./ids";
import { ExternalImport } from "./imports";
import { FontFace, LibraryContent } from "./library";
import { sortByStoredOrder } from "./order";
import { Page } from "./page";
import { Snapshot } from "./snapshot";
import { TokenSet } from "./tokens";

export const Breakpoint = z.object({
  id: z.string(),
  name: z.string(),
  width: z.number().positive(),
  height: z.number().positive().optional(),
});
export type Breakpoint = z.infer<typeof Breakpoint>;

function idOf(entry: unknown): unknown {
  return typeof entry === "object" && entry !== null && "id" in entry ? entry.id : undefined;
}

/**
 * Stored breakpoints in display order (see `storedOrder`), keeping the first entry of each id:
 * concurrent edits merged from older clients can leave several entries with the same id.
 */
export function orderedBreakpoints<T>(entries: readonly T[]): T[] {
  const seen = new Set<unknown>();
  return sortByStoredOrder(entries).filter((entry) => {
    const id = idOf(entry);
    if (id === undefined) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Breakpoint readers use when concurrent removals left none: the default of new projects. */
export const FALLBACK_BREAKPOINT: Breakpoint = { id: "desktop", name: "Desktop", width: 1280 };

/**
 * Repairs what concurrent edits can break in stored breakpoint settings, the same way on every
 * peer: entries in display order with one entry per id (see `orderedBreakpoints`), the fallback
 * breakpoint when none is left, and the first breakpoint as default when the stored one is gone.
 */
export function repairBreakpoints<T>(
  ordered: readonly T[],
  storedDefault: unknown,
): { breakpoints: (T | Breakpoint)[]; defaultBreakpointId: unknown } {
  const breakpoints = ordered.length > 0 ? [...ordered] : [FALLBACK_BREAKPOINT];
  const ids = breakpoints.map(idOf);
  return {
    breakpoints,
    defaultBreakpointId: ids.includes(storedDefault) ? storedDefault : ids[0],
  };
}

function repairStoredSettings(value: unknown): unknown {
  if (typeof value !== "object" || value === null || !("breakpoints" in value)) return value;
  if (!Array.isArray(value.breakpoints)) return value;
  const stored: unknown = "defaultBreakpointId" in value ? value.defaultBreakpointId : undefined;
  // A default of another type is invalid content, not a merge result: validation reports it.
  if (stored !== undefined && typeof stored !== "string") return value;
  return { ...value, ...repairBreakpoints(orderedBreakpoints(value.breakpoints), stored) };
}

/** Stored entries also carry `order`; reading sorts by it, repairs the list and drops it. */
export const ProjectSettings = z.preprocess(
  repairStoredSettings,
  z.object({
    breakpoints: z.array(Breakpoint),
    defaultBreakpointId: z.string(),
    defaultFont: FontFace.shape.family.optional(),
    visualEditor: z.object({ writeTailwind: z.boolean() }),
  }),
);
export type ProjectSettings = z.infer<typeof ProjectSettings>;

export const ProjectMeta = z.object({
  schemaVersion: z.number().int().nonnegative(),
  settings: ProjectSettings,
});
export type ProjectMeta = z.infer<typeof ProjectMeta>;

export const ProjectDoc = z.object({
  meta: ProjectMeta,
  boards: z.record(BoardId, Board),
  pages: z.record(PageId, Page),
  snapshots: z.record(SnapshotId, Snapshot),
  tokens: TokenSet,
  library: LibraryContent,
  imports: z.record(ImportId, ExternalImport),
});
export type ProjectDoc = z.infer<typeof ProjectDoc>;
