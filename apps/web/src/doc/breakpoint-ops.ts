import {
  Breakpoint,
  newId,
  transact,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { z } from "zod";

/*
 * Project breakpoints (02 · ProjectSettings). Frames bound to a breakpoint follow later edits of
 * its width: the stored viewport width and node width are rewritten in the same transaction as the
 * setting, so geometry readers (selection, snapping, exports, agents) never see them disagree and
 * one undo step reverts both. Frames keep their own height: a breakpoint height only seeds the
 * frames created from it.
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
  breakpoints: z.array(Breakpoint.catch({ id: "", name: "", width: 1 })),
  defaultBreakpointId: z.string().catch(""),
});

/** The settings as peers wrote them: invalid entries are dropped, nothing is trusted blindly. */
export function readBreakpointSettings(project: ProjectDocAccessor): BreakpointSettings {
  const parsed = Settings.safeParse(project.meta.get("settings"));
  if (!parsed.success) return { breakpoints: [], defaultBreakpointId: "" };
  return {
    breakpoints: parsed.data.breakpoints.filter((entry) => entry.id !== ""),
    defaultBreakpointId: parsed.data.defaultBreakpointId,
  };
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

/** Runs `change` on every frame of every board that is bound to `breakpointId`. */
function forBoundFrames(
  project: ProjectDocAccessor,
  breakpointId: string,
  change: (frame: FrameAccessor, viewport: z.infer<typeof ViewportOf>) => void,
): void {
  for (const boardId of project.boards.ids()) {
    const nodes = project.boards.at(boardId)?.record("nodes");
    for (const nodeId of nodes?.ids() ?? []) {
      const frame = frameAccessor(project, boardId, nodeId);
      if (!frame) continue;
      const viewport = ViewportOf.safeParse(frame.y.get("viewport"));
      if (viewport.success && viewport.data.breakpointId === breakpointId) {
        change(frame, viewport.data);
      }
    }
  }
}

type FrameAccessor = NonNullable<ReturnType<typeof frameAccessor>>;

function frameAccessor(project: ProjectDocAccessor, boardId: BoardId, nodeId: NodeId) {
  const node = project.boards.at(boardId)?.record("nodes")?.at(nodeId);
  return node?.get("type") === "frame" ? node : undefined;
}

/** Adds a breakpoint after the others; returns its id. */
export function addBreakpoint(
  project: ProjectDocAccessor,
  input: { name: string; width: number; height?: number },
): BreakpointResult & { id?: string } {
  const list = project.meta.object("settings")?.list("breakpoints");
  if (!list) return fail("not_found");
  const name = input.name.trim().slice(0, BREAKPOINT_NAME_MAX);
  if (name === "") return fail("name_empty");
  if (taken(list.toArray(), name)) return fail("name_taken");
  if (!validWidth(input.width)) return fail("width_range");
  if (input.height !== undefined && !validHeight(input.height)) return fail("height_range");
  const id = newId<"Breakpoint">();
  list.push(
    [
      Breakpoint.parse({
        id,
        name,
        width: input.width,
        ...(input.height === undefined ? {} : { height: input.height }),
      }),
    ],
    "user",
  );
  return { ok: true, id };
}

export type BreakpointPatch = { name?: string; width?: number; height?: number | null };

/**
 * Edits a breakpoint. A width change reaches every frame bound to it, in the same transaction.
 * `height: null` clears the optional height.
 */
export function updateBreakpoint(
  project: ProjectDocAccessor,
  id: string,
  patch: BreakpointPatch,
): BreakpointResult {
  const list = project.meta.object("settings")?.list("breakpoints");
  const items = list?.toArray() ?? [];
  const index = items.findIndex((entry) => entry.id === id);
  const current = items[index];
  if (!list || !current) return fail("not_found");
  const name = patch.name === undefined ? current.name : patch.name.trim();
  if (name === "") return fail("name_empty");
  if (name.length > BREAKPOINT_NAME_MAX) return fail("name_empty");
  if (taken(items, name, id)) return fail("name_taken");
  const width = patch.width ?? current.width;
  if (!validWidth(width)) return fail("width_range");
  if (typeof patch.height === "number" && !validHeight(patch.height)) return fail("height_range");
  const height = patch.height === undefined ? current.height : (patch.height ?? undefined);
  const next = Breakpoint.parse({
    id,
    name,
    width,
    ...(height === undefined ? {} : { height }),
  });
  transact(project.doc, "user", () => {
    list.delete(index, 1, "user");
    list.insert(index, [next], "user");
    if (width === current.width) return;
    forBoundFrames(project, id, (frame, viewport) => {
      frame.update({ viewport: { ...viewport, width }, w: width }, "user");
    });
  });
  return OK;
}

/** Makes a breakpoint the default of the project (new frames use it). */
export function setDefaultBreakpoint(project: ProjectDocAccessor, id: string): BreakpointResult {
  const settings = project.meta.object("settings");
  if (
    !settings
      ?.list("breakpoints")
      ?.toArray()
      .some((entry) => entry.id === id)
  ) {
    return fail("not_found");
  }
  settings.set("defaultBreakpointId", id, "user");
  return OK;
}

/**
 * Removes a breakpoint. Frames bound to it keep their width and become custom. The default
 * breakpoint and the last one cannot be removed.
 */
export function removeBreakpoint(project: ProjectDocAccessor, id: string): BreakpointResult {
  const settings = project.meta.object("settings");
  const list = settings?.list("breakpoints");
  const items = list?.toArray() ?? [];
  const index = items.findIndex((entry) => entry.id === id);
  if (!list || index === -1) return fail("not_found");
  if (items.length < 2) return fail("last");
  if (readBreakpointSettings(project).defaultBreakpointId === id) return fail("is_default");
  transact(project.doc, "user", () => {
    list.delete(index, 1, "user");
    forBoundFrames(project, id, (frame, viewport) => {
      const custom = { width: viewport.width, height: viewport.height };
      frame.update({ viewport: custom }, "user");
    });
  });
  return OK;
}
