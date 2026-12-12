import {
  isKnownAction,
  PageId,
  Snapshot,
  SnapshotId,
  type Action,
  type ProjectDocAccessor,
  type Target,
} from "@virta/schema";
import { readSnapshot } from "@virta/schema/ops";
import * as Y from "yjs";
import { z } from "zod";
import { defineTool, type ToolRegistry } from "../registry";
import {
  capped,
  clip,
  found,
  jsonResult,
  MAX_SNAPSHOT_ACTIONS,
  MAX_STRUCTURE_ITEMS,
  ProjectIdInput,
} from "./common";

/** Longest selector text (css, role, name, text fallback) an action summary carries. */
const MAX_SELECTOR_CHARS = 200;

type FrameRef = { boardId: string; frameId: string };

/**
 * The frames showing the given snapshots of `pageId` (they select the snapshot and show its
 * page), in one pass over the boards that reads two fields per node.
 */
function framesShowing(
  project: ProjectDocAccessor,
  pageId: string,
  snapshotIds: ReadonlySet<string>,
): Map<string, FrameRef[]> {
  const frames = new Map<string, FrameRef[]>();
  for (const boardId of project.boards.ids()) {
    const nodes = project.boards.at(boardId)?.record("nodes");
    for (const [nodeId, node] of nodes?.y.entries() ?? []) {
      if (!(node instanceof Y.Map) || node.get("type") !== "frame") continue;
      const snapshotId: unknown = node.get("snapshotId");
      if (typeof snapshotId !== "string" || !snapshotIds.has(snapshotId)) continue;
      if (node.get("pageId") !== pageId) continue;
      const list = frames.get(snapshotId);
      const ref = { boardId, frameId: nodeId };
      if (list) list.push(ref);
      else frames.set(snapshotId, [ref]);
    }
  }
  return frames;
}

/** A snapshot's fields without its actions, read without parsing the actions. */
const SnapshotMeta = Snapshot.omit({ actions: true, repair: true });

/**
 * The snapshots of a page in their order (12 · Tools, `snapshot.list`). One pass reads each
 * snapshot's page id; only the page's snapshots are read further, never their actions.
 */
export function snapshotList(project: ProjectDocAccessor, pageId: string) {
  found(project.pages.get(pageId as PageId), "Page");
  const entries: (z.infer<typeof SnapshotMeta> & { actionCount: number })[] = [];
  for (const [id, entry] of project.snapshots.y.entries()) {
    if (!(entry instanceof Y.Map)) continue;
    const stored = entry as Y.Map<unknown>;
    if (stored.get("pageId") !== pageId) continue;
    const meta = SnapshotMeta.safeParse({
      id,
      pageId,
      name: stored.get("name"),
      initialUrlHash: stored.get("initialUrlHash"),
      order: stored.get("order"),
    });
    const actions: unknown = stored.get("actions");
    if (!meta.success) continue;
    entries.push({
      ...meta.data,
      actionCount: actions instanceof Y.Array || Array.isArray(actions) ? actions.length : 0,
    });
  }
  const order = (entry: { order?: string | undefined }) => entry.order ?? "";
  entries.sort((a, b) =>
    order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const list = capped(entries, MAX_STRUCTURE_ITEMS);
  const frames = framesShowing(project, pageId, new Set(list.items.map((entry) => entry.id)));
  return {
    pageId,
    snapshots: list.items.map((snapshot) => ({
      id: snapshot.id,
      name: snapshot.name,
      actionCount: snapshot.actionCount,
      ...(snapshot.initialUrlHash === undefined ? {} : { initialUrlHash: snapshot.initialUrlHash }),
      frames: frames.get(snapshot.id) ?? [],
    })),
    truncated: list.truncated,
  };
}

/** A target as a selector: its vid, or its fallbacks clipped. */
function selectorOf(target: Target) {
  const fallback = target.fallback;
  const clipped = fallback && {
    ...(fallback.css === undefined ? {} : { css: clip(fallback.css, MAX_SELECTOR_CHARS).text }),
    ...(fallback.role === undefined ? {} : { role: clip(fallback.role, MAX_SELECTOR_CHARS).text }),
    ...(fallback.name === undefined ? {} : { name: clip(fallback.name, MAX_SELECTOR_CHARS).text }),
    ...(fallback.text === undefined ? {} : { text: clip(fallback.text, MAX_SELECTOR_CHARS).text }),
  };
  return {
    ...("vid" in target ? { vid: target.vid } : {}),
    ...(clipped === undefined ? {} : { fallback: clipped }),
  };
}

const withTarget = (target: Target | undefined) =>
  target === undefined ? {} : { target: selectorOf(target) };

/** A key name (Enter, Tab, ArrowDown...) or a shortcut is kept; a lone character is not. */
const keyOf = (key: string, modifiers: readonly string[] | undefined) =>
  key.length > 1 || (modifiers ?? []).some((modifier) => modifier !== "shift")
    ? { key }
    : { keyRedacted: true };

/**
 * What an action does, without the values it enters: typed text, selected options, set values,
 * attribute and storage values, navigation queries and evaluated code are reduced to their size.
 * Fields are listed one by one, so a field added later never leaks; an action of a kind this
 * version does not know is reduced to its kind.
 */
export function actionSummary(action: Action): Record<string, unknown> {
  if (!isKnownAction(action)) return { t: action.t };
  switch (action.t) {
    case "click":
      return {
        t: action.t,
        ...withTarget(action.target),
        ...(action.button === undefined ? {} : { button: action.button }),
        ...(action.modifiers === undefined ? {} : { modifiers: action.modifiers }),
        ...(action.count === undefined ? {} : { count: action.count }),
      };
    case "hover":
    case "focus":
    case "blur":
    case "submit":
      return { t: action.t, ...withTarget(action.target) };
    case "type":
      return {
        t: action.t,
        ...withTarget(action.target),
        textLength: action.text.length,
        ...(action.replace === undefined ? {} : { replace: action.replace }),
      };
    case "press":
      return {
        t: action.t,
        ...keyOf(action.key, action.modifiers),
        ...(action.modifiers === undefined ? {} : { modifiers: action.modifiers }),
        ...withTarget(action.target),
      };
    case "check":
      return { t: action.t, ...withTarget(action.target), checked: action.checked };
    case "select":
      return { t: action.t, ...withTarget(action.target), valueCount: action.values.length };
    case "setValue":
      return { t: action.t, ...withTarget(action.target), valueLength: action.value.length };
    case "upload":
      return { t: action.t, ...withTarget(action.target), assetCount: action.assetIds.length };
    case "scroll":
      return {
        t: action.t,
        ...withTarget(action.target),
        ...(action.x === undefined ? {} : { x: action.x }),
        ...(action.y === undefined ? {} : { y: action.y }),
        ...(action.to === undefined ? {} : { to: action.to }),
      };
    case "drag":
      return {
        t: action.t,
        from: selectorOf(action.from),
        to: "dx" in action.to ? { dx: action.to.dx, dy: action.to.dy } : selectorOf(action.to),
      };
    case "navigate":
      return {
        t: action.t,
        ...(action.hash === undefined ? {} : { hashLength: action.hash.length }),
        ...(action.query === undefined ? {} : { queryLength: action.query.length }),
      };
    case "wait":
      return {
        t: action.t,
        ...(action.ms === undefined ? {} : { ms: action.ms }),
        ...(action.for === undefined
          ? {}
          : { for: { target: selectorOf(action.for.target), state: action.for.state } }),
      };
    case "setAttr":
      return {
        t: action.t,
        ...withTarget(action.target),
        name: clip(action.name, MAX_SELECTOR_CHARS).text,
        ...(action.value === null ? { removed: true } : { valueLength: action.value.length }),
      };
    case "setClass":
      return {
        t: action.t,
        ...withTarget(action.target),
        ...(action.add === undefined ? {} : { add: action.add }),
        ...(action.remove === undefined ? {} : { remove: action.remove }),
      };
    case "setStorage":
      return {
        t: action.t,
        area: action.area,
        key: clip(action.key, MAX_SELECTOR_CHARS).text,
        ...(action.value === null ? { removed: true } : {}),
      };
    case "eval":
      return { t: action.t, codeLength: action.code.length };
    case "forceState":
      return { t: action.t, ...withTarget(action.target), states: action.states };
  }
}

/**
 * One snapshot (12 · Tools, `snapshot.get`): what each action does, never the values it enters
 * (see `actionSummary`); long action lists are capped.
 */
export function snapshotDetail(project: ProjectDocAccessor, snapshotId: string) {
  const snapshot = found(readSnapshot(project, snapshotId as SnapshotId), "Snapshot");
  const actions = capped(snapshot.actions, MAX_SNAPSHOT_ACTIONS);
  const frames = framesShowing(project, snapshot.pageId, new Set([snapshot.id]));
  return {
    id: snapshot.id,
    pageId: snapshot.pageId,
    name: snapshot.name,
    ...(snapshot.initialUrlHash === undefined ? {} : { initialUrlHash: snapshot.initialUrlHash }),
    actions: actions.items.map(actionSummary),
    actionCount: snapshot.actions.length,
    ...(snapshot.repair === undefined ? {} : { repair: snapshot.repair }),
    frames: frames.get(snapshot.id) ?? [],
    truncated: actions.truncated,
  };
}

export function registerSnapshotTools(registry: ToolRegistry): void {
  registry.register(
    defineTool({
      name: "snapshot.list",
      title: "List snapshots",
      description:
        "Snapshots (recorded states) of a page in their order, with action counts and the frames showing each.",
      input: z.strictObject({ projectId: ProjectIdInput, pageId: PageId.describe("Page id") }),
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, pageId }, { session }) =>
        jsonResult(snapshotList(await (await session(projectId)).project(), pageId)),
    }),
  );
  registry.register(
    defineTool({
      name: "snapshot.get",
      title: "Get a snapshot",
      description:
        "One snapshot: the actions replayed on its page to reach the state (targets by vid; entered values such as typed text are reported only by their size), pending repairs and the frames showing it.",
      input: z.strictObject({
        projectId: ProjectIdInput,
        snapshotId: SnapshotId.describe("Snapshot id"),
      }),
      permission: "read",
      annotations: { readOnlyHint: true },
      handler: async ({ projectId, snapshotId }, { session }) =>
        jsonResult(snapshotDetail(await (await session(projectId)).project(), snapshotId)),
    }),
  );
}
