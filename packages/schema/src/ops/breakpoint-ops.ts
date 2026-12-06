import { z } from "zod";
import {
  Breakpoint,
  newId,
  layoutObjectList,
  orderedBreakpoints,
  ProjectMetaYShape,
  repairBreakpoints,
  storedOrder,
  transact,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
} from "../index";

/*
 * Project breakpoints (02 · ProjectSettings). Frames bound to a breakpoint follow later edits of
 * its width: the stored viewport width and node width are rewritten in the same transaction as the
 * setting, so geometry readers (selection, snapping, exports, agents) never see them disagree and
 * one undo step reverts both. Frames keep their own height: a breakpoint height only seeds the
 * frames created from it.
 *
 * Each breakpoint is a shared map inside the stored list (schema version 3): edits write only the
 * fields that change, so peers editing the same breakpoint merge field by field (last writer wins
 * per field) and an edit concurrent with a removal does not bring the breakpoint back. Reading
 * repairs what concurrent edits can break (several entries with one id from older clients, a
 * default that was removed, no breakpoint left) the same way on every peer; the next write
 * persists the repair.
 */

export const BREAKPOINT_WIDTH_MIN = 200;
export const BREAKPOINT_WIDTH_MAX = 3840;
export const BREAKPOINT_HEIGHT_MIN = 100;
export const BREAKPOINT_NAME_MAX = 40;

export type BreakpointSettings = { breakpoints: Breakpoint[]; defaultBreakpointId: string };

export type BreakpointError =
  | "name_empty"
  | "name_taken"
  | "width_range"
  | "height_range"
  | "not_found"
  | "is_default"
  | "last";

export type BreakpointResult = { ok: true } | { ok: false; error: BreakpointError };

const OK: BreakpointResult = { ok: true };
const fail = (error: BreakpointError): BreakpointResult => ({ ok: false, error });

const Settings = z.object({
  breakpoints: z.array(z.unknown()),
  defaultBreakpointId: z.string().catch(""),
});

/** Valid stored breakpoints in display order, one per id (the first one wins). */
function liveBreakpoints(stored: readonly unknown[]): Breakpoint[] {
  const valid = stored.flatMap((entry, index) => {
    const parsed = Breakpoint.safeParse(entry);
    return parsed.success && parsed.data.id !== ""
      ? [{ id: parsed.data.id, order: storedOrder(entry, index), breakpoint: parsed.data }]
      : [];
  });
  return orderedBreakpoints(valid).map((entry) => entry.breakpoint);
}

/**
 * The settings as peers wrote them, repaired deterministically: invalid entries are dropped,
 * duplicate ids keep the first entry in display order, a project left without breakpoints gets
 * `FALLBACK_BREAKPOINT`, and a default that no longer exists becomes the first breakpoint.
 */
export function readBreakpointSettings(project: ProjectDocAccessor): BreakpointSettings {
  const parsed = Settings.safeParse(project.meta.get("settings"));
  if (!parsed.success) return { breakpoints: [], defaultBreakpointId: "" };
  const repaired = repairBreakpoints(
    liveBreakpoints(parsed.data.breakpoints),
    parsed.data.defaultBreakpointId,
  );
  const breakpoints = repaired.breakpoints;
  const defaultBreakpointId = String(repaired.defaultBreakpointId);
  return { breakpoints, defaultBreakpointId };
}

export function sameBreakpointSettings(a: BreakpointSettings, b: BreakpointSettings): boolean {
  return (
    a.defaultBreakpointId === b.defaultBreakpointId &&
    a.breakpoints.length === b.breakpoints.length &&
    a.breakpoints.every((entry, index) => {
      const other = b.breakpoints[index];
      return (
        other !== undefined &&
        entry.id === other.id &&
        entry.name === other.name &&
        entry.width === other.width &&
        entry.height === other.height
      );
    })
  );
}

/** The default breakpoint; the first one when the stored default is gone. */
export function defaultBreakpointOf(settings: BreakpointSettings): Breakpoint | undefined {
  return (
    settings.breakpoints.find((entry) => entry.id === settings.defaultBreakpointId) ??
    settings.breakpoints[0]
  );
}

export function validWidth(width: number): boolean {
  return Number.isInteger(width) && width >= BREAKPOINT_WIDTH_MIN && width <= BREAKPOINT_WIDTH_MAX;
}

export function validHeight(height: number): boolean {
  return Number.isInteger(height) && height >= BREAKPOINT_HEIGHT_MIN;
}

const taken = (list: readonly Breakpoint[], name: string, except?: string) =>
  list.some((entry) => entry.id !== except && entry.name.toLowerCase() === name.toLowerCase());

const ViewportOf = z.object({
  breakpointId: z.string().optional(),
  width: z.number(),
  height: z.union([z.number(), z.literal("auto")]),
});

type FrameViewport = z.infer<typeof ViewportOf>;

/**
 * Runs `change` on every frame of every board bound to a breakpoint for which `bound` is true.
 * A frame bound to a breakpoint that no longer exists (a removal merged with a concurrent edit)
 * is custom for every reader; the next breakpoint write drops its binding.
 */
function forBoundFrames(
  project: ProjectDocAccessor,
  bound: (breakpointId: string) => boolean,
  change: (frame: FrameAccessor, viewport: FrameViewport) => void,
): void {
  for (const boardId of project.boards.ids()) {
    const nodes = project.boards.at(boardId)?.record("nodes");
    for (const nodeId of nodes?.ids() ?? []) {
      const frame = frameAccessor(project, boardId, nodeId);
      if (!frame) continue;
      const viewport = ViewportOf.safeParse(frame.y.get("viewport"));
      const breakpointId = viewport.success ? viewport.data.breakpointId : undefined;
      if (viewport.success && breakpointId !== undefined && bound(breakpointId)) {
        change(frame, viewport.data);
      }
    }
  }
}

/**
 * Makes a frame custom at its current size. Its width is written with the viewport so that, merged
 * with a concurrent width edit (which writes both too), one peer wins both fields and the frame
 * box and viewport keep agreeing.
 */
function unbind(frame: FrameAccessor, viewport: FrameViewport) {
  const custom = { width: viewport.width, height: viewport.height };
  frame.update({ viewport: custom, w: frame.get("w") }, "user");
}

type FrameAccessor = NonNullable<ReturnType<typeof frameAccessor>>;

function frameAccessor(project: ProjectDocAccessor, boardId: BoardId, nodeId: NodeId) {
  const node = project.boards.at(boardId)?.record("nodes")?.at(nodeId);
  return node?.get("type") === "frame" ? node : undefined;
}

type BreakpointList = NonNullable<ReturnType<typeof breakpointList>>;

function breakpointList(project: ProjectDocAccessor) {
  return project.meta.object("settings")?.objects("breakpoints");
}

/** Stored position of the entry that represents `id` when reading (see `liveBreakpoints`); -1 if none. */
function storedIndex(list: BreakpointList, id: string): number {
  let found = -1;
  let foundOrder = 0;
  list.toArray().forEach((entry: unknown, index) => {
    const parsed = Breakpoint.safeParse(entry);
    if (!parsed.success || parsed.data.id !== id) return;
    const order = storedOrder(entry, index);
    if (found === -1 || order < foundOrder) {
      found = index;
      foundOrder = order;
    }
  });
  return found;
}

/**
 * Runs `write` in one user transaction after persisting what reading repaired (see
 * `readBreakpointSettings`): entries still stored as plain values become shared maps in place,
 * entries that lost a duplicate-id tie are removed, the fallback breakpoint is stored when none
 * is left, and the stored default is set to the live one. Returns false without writing when the
 * project has no settings.
 */
function editBreakpoints(
  project: ProjectDocAccessor,
  live: BreakpointSettings,
  write: (list: BreakpointList) => void,
): boolean {
  const settings = project.meta.object("settings");
  if (!settings) return false;
  transact(project.doc, "user", () => {
    layoutObjectList(
      settings.y,
      "breakpoints",
      ProjectMetaYShape.fields.settings.fields.breakpoints,
    );
    if (!breakpointList(project)) settings.set("breakpoints", [], "user");
    const list = breakpointList(project)!;
    const winners = new Set(live.breakpoints.map((entry) => storedIndex(list, entry.id)));
    const ids = new Set(live.breakpoints.map((entry) => entry.id));
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const id = list.get(index)?.id;
      if (id !== undefined && ids.has(id) && !winners.has(index)) list.delete(index, 1, "user");
    }
    if (winners.has(-1)) list.push(live.breakpoints, "user");
    if (settings.get("defaultBreakpointId") !== live.defaultBreakpointId) {
      settings.set("defaultBreakpointId", live.defaultBreakpointId, "user");
    }
    const liveIds = new Set(live.breakpoints.map((entry) => entry.id));
    forBoundFrames(project, (breakpointId) => !liveIds.has(breakpointId), unbind);
    write(list);
  });
  return true;
}

/** Order value that puts a new breakpoint after every stored one. */
function nextOrder(list: BreakpointList): number {
  return list
    .toArray()
    .reduce<number>((max, entry, index) => Math.max(max, storedOrder(entry, index) + 1), 0);
}

/** Adds a breakpoint after the others; returns its id. */
export function addBreakpoint(
  project: ProjectDocAccessor,
  input: { name: string; width: number; height?: number },
): BreakpointResult & { id?: string } {
  const live = readBreakpointSettings(project);
  const name = input.name.trim().slice(0, BREAKPOINT_NAME_MAX);
  if (name === "") return fail("name_empty");
  if (taken(live.breakpoints, name)) return fail("name_taken");
  if (!validWidth(input.width)) return fail("width_range");
  if (input.height !== undefined && !validHeight(input.height)) return fail("height_range");
  const id = newId<"Breakpoint">();
  const breakpoint = Breakpoint.parse({
    id,
    name,
    width: input.width,
    ...(input.height === undefined ? {} : { height: input.height }),
  });
  const added = editBreakpoints(project, live, (list) => {
    const entry: Breakpoint & { order: number } = { ...breakpoint, order: nextOrder(list) };
    list.push([entry], "user");
  });
  return added ? { ok: true, id } : fail("not_found");
}

export type BreakpointPatch = { name?: string; width?: number; height?: number | null };

/**
 * Edits a breakpoint, writing only the fields that change. A width change reaches every frame
 * bound to it, in the same transaction. `height: null` clears the optional height.
 */
export function updateBreakpoint(
  project: ProjectDocAccessor,
  id: string,
  patch: BreakpointPatch,
): BreakpointResult {
  const live = readBreakpointSettings(project);
  const current = live.breakpoints.find((entry) => entry.id === id);
  if (!current) return fail("not_found");
  const name = patch.name === undefined ? current.name : patch.name.trim();
  if (name === "") return fail("name_empty");
  if (name.length > BREAKPOINT_NAME_MAX) return fail("name_empty");
  if (taken(live.breakpoints, name, id)) return fail("name_taken");
  const width = patch.width ?? current.width;
  if (!validWidth(width)) return fail("width_range");
  if (typeof patch.height === "number" && !validHeight(patch.height)) return fail("height_range");
  const height = patch.height === undefined ? current.height : (patch.height ?? undefined);
  const changes: Partial<Breakpoint> = {};
  if (name !== current.name) changes.name = name;
  if (width !== current.width) changes.width = width;
  if (height !== current.height) changes.height = height;
  const edited = editBreakpoints(project, live, (list) => {
    list.at(storedIndex(list, id))?.update(changes, "user");
    if (width === current.width) return;
    forBoundFrames(
      project,
      (breakpointId) => breakpointId === id,
      (frame, viewport) => frame.update({ viewport: { ...viewport, width }, w: width }, "user"),
    );
  });
  return edited ? OK : fail("not_found");
}

/** Makes a breakpoint the default of the project (new frames use it). */
export function setDefaultBreakpoint(project: ProjectDocAccessor, id: string): BreakpointResult {
  const live = readBreakpointSettings(project);
  if (!live.breakpoints.some((entry) => entry.id === id)) return fail("not_found");
  const edited = editBreakpoints(project, live, () => {
    project.meta.object("settings")?.set("defaultBreakpointId", id, "user");
  });
  return edited ? OK : fail("not_found");
}

/**
 * Removes a breakpoint (every stored entry with its id). Frames bound to it keep their size and
 * become custom (see `unbind`). The default breakpoint and the last one cannot be removed.
 */
export function removeBreakpoint(project: ProjectDocAccessor, id: string): BreakpointResult {
  const live = readBreakpointSettings(project);
  if (!live.breakpoints.some((entry) => entry.id === id)) return fail("not_found");
  if (live.breakpoints.length < 2) return fail("last");
  if (live.defaultBreakpointId === id) return fail("is_default");
  const removed = editBreakpoints(project, live, (list) => {
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (list.get(index)?.id === id) list.delete(index, 1, "user");
    }
    forBoundFrames(project, (breakpointId) => breakpointId === id, unbind);
  });
  return removed ? OK : fail("not_found");
}
