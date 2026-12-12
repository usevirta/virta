import {
  newId,
  Snapshot,
  transact,
  type Action,
  type BoardId,
  type NodeId,
  type PageId,
  type ProjectDocAccessor,
  type SnapshotId,
} from "../index";
import { MAX_NAME_LENGTH } from "./board-ops";
import { removeSubtreesBypassingLocks } from "./node-ops";
import { keysBetween, zTag } from "./z-order";
import type { AffectedFrame } from "./page-ops";
import type { OrphanedRef, OrphanRefProvider } from "../vid/orphans";

/*
 * Snapshots of a page (02 · Project document, 05): entries of the project `snapshots` map, edited
 * field by field (last writer wins per field). Their order among the snapshots of a page is a
 * fractional key `order` on each entry (same keys as the board z-order), so a reorder writes only
 * the moved entry and concurrent creates, renames, moves and deletes all merge.
 *
 * A frame shows one snapshot of its page or the page's default state (`snapshotId: null`). A frame
 * may point at a snapshot that is gone (deleted by a peer while another selected it): it reads as
 * the default state and nothing is written to repair it.
 */

/** A snapshot of a page, as listed in the inspector. */
export type PageSnapshot = Snapshot & { order: string };

const byOrder = (a: PageSnapshot, b: PageSnapshot) =>
  a.order < b.order ? -1 : a.order > b.order ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** A snapshot entry as stored (entries come from peers, so they are validated); null when invalid. */
export function readSnapshot(project: ProjectDocAccessor, id: SnapshotId): Snapshot | null {
  const parsed = Snapshot.safeParse(project.snapshots.get(id));
  return parsed.success ? parsed.data : null;
}

/** The snapshots of a page in their order (`(order, id)`, a missing key first). */
export function readPageSnapshots(project: ProjectDocAccessor, pageId: PageId): PageSnapshot[] {
  const snapshots: PageSnapshot[] = [];
  for (const id of project.snapshots.ids()) {
    const snapshot = readSnapshot(project, id);
    if (snapshot?.pageId === pageId) snapshots.push({ ...snapshot, order: snapshot.order ?? "" });
  }
  return snapshots.sort(byOrder);
}

/** A trimmed, length-limited name; null when nothing is left. */
function cleanName(name: string): string | null {
  const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
  return trimmed === "" ? null : trimmed;
}

export type NewSnapshot = { id?: SnapshotId; pageId: PageId; name: string; actions?: Action[] };

/**
 * Adds a snapshot after the last one of its page, in one user transaction. Returns it, or null
 * when the page is gone or the name is empty.
 */
export function createSnapshot(project: ProjectDocAccessor, input: NewSnapshot): Snapshot | null {
  if (input.id && project.snapshots.has(input.id)) return null;
  const name = cleanName(input.name);
  if (name === null || !project.pages.has(input.pageId)) return null;
  const last = readPageSnapshots(project, input.pageId).at(-1)?.order ?? "";
  const snapshot = Snapshot.parse({
    id: input.id ?? newId<"SnapshotId">(),
    pageId: input.pageId,
    name,
    actions: input.actions ?? [],
    order: keysBetween(last, null, 1, zTag(project.doc))[0],
  });
  transact(project.doc, "user", () => {
    project.snapshots.set(snapshot.id, snapshot, "user");
  });
  return snapshot;
}

/** Renames a snapshot; false when it is gone or the name is empty. */
export function renameSnapshot(project: ProjectDocAccessor, id: SnapshotId, name: string): boolean {
  const entry = project.snapshots.at(id);
  const cleaned = cleanName(name);
  if (!entry || cleaned === null) return false;
  transact(project.doc, "user", () => {
    entry.set("name", cleaned, "user");
  });
  return true;
}

/**
 * Moves a snapshot to `index` among the snapshots of its page (clamped). Only its key is written,
 * unless its new neighbours share a key (entries written without one): then the whole list of
 * the page gets fresh keys, in its current order. Returns false when nothing moved.
 */
export function moveSnapshot(project: ProjectDocAccessor, id: SnapshotId, index: number): boolean {
  const snapshot = readSnapshot(project, id);
  if (!snapshot) return false;
  const list = readPageSnapshots(project, snapshot.pageId);
  const from = list.findIndex((entry) => entry.id === id);
  const others = list.filter((entry) => entry.id !== id);
  const to = Math.max(0, Math.min(others.length, Math.round(index)));
  if (to === from) return false;
  const low = others[to - 1]?.order ?? "";
  const high = others[to]?.order ?? null;
  const tag = zTag(project.doc);
  transact(project.doc, "user", () => {
    if (high === null || low < high) {
      project.snapshots.at(id)?.set("order", keysBetween(low, high, 1, tag)[0], "user");
      return;
    }
    const ordered = [...others.slice(0, to), list[from]!, ...others.slice(to)];
    const keys = keysBetween("", null, ordered.length, tag);
    ordered.forEach((entry, position) => {
      project.snapshots.at(entry.id)?.set("order", keys[position], "user");
    });
  });
  return true;
}

/**
 * Frames (on every board) whose `snapshotId` is `snapshotId`, and whether they show it: a frame
 * moved to another page concurrently keeps a dangling id it does not show.
 */
function framesReferencing(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId,
): { frame: AffectedFrame; shown: boolean }[] {
  const pageId = readSnapshot(project, snapshotId)?.pageId;
  const frames: { frame: AffectedFrame; shown: boolean }[] = [];
  for (const boardId of project.boards.ids()) {
    const nodes = project.boards.at(boardId)?.record("nodes");
    for (const nodeId of nodes?.ids() ?? []) {
      const node = nodes?.at(nodeId)?.y;
      if (node?.get("type") !== "frame" || node.get("snapshotId") !== snapshotId) continue;
      const name = node.get("name");
      frames.push({
        frame: { boardId, nodeId, name: typeof name === "string" ? name : undefined },
        shown: pageId !== undefined && node.get("pageId") === pageId,
      });
    }
  }
  return frames;
}

/** Frames (on every board) that show `snapshotId`: they select it and show its page. */
export function framesShowingSnapshot(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId,
): AffectedFrame[] {
  return framesReferencing(project, snapshotId)
    .filter(({ shown }) => shown)
    .map(({ frame }) => frame);
}

/** What to do with the frames showing a deleted snapshot (02 · Deletions). */
export type SnapshotFramesChoice = "default" | "delete";

/**
 * Deletes a snapshot in one user transaction (one undo step). The frames showing it go back to
 * the page's default state, or are deleted (with their flows, starting points and votes, as when
 * deleting frames). Returns the frames concerned, or null when the snapshot is gone.
 */
export function deleteSnapshot(
  project: ProjectDocAccessor,
  id: SnapshotId,
  frames: SnapshotFramesChoice,
): AffectedFrame[] | null {
  if (!project.snapshots.has(id)) return null;
  const referencing = framesReferencing(project, id);
  const affected = referencing.filter(({ shown }) => shown).map(({ frame }) => frame);
  // Frames that only keep a dangling id go back to the default state whatever the choice.
  const cleared = referencing
    .filter(({ shown }) => frames === "default" || !shown)
    .map(({ frame }) => frame);
  transact(project.doc, "user", () => {
    if (frames === "delete") {
      for (const boardId of new Set(affected.map((frame) => frame.boardId))) {
        const ids = affected.filter((frame) => frame.boardId === boardId).map((f) => f.nodeId);
        removeSubtreesBypassingLocks(project, boardId, ids);
      }
    }
    for (const frame of cleared) {
      project.boards
        .at(frame.boardId)
        ?.record("nodes")
        ?.at(frame.nodeId)
        ?.update({ snapshotId: null }, "user");
    }
    project.snapshots.delete(id, "user");
  });
  return affected;
}

/**
 * Shows a snapshot of the frame's page in the frame, or its default state (null). False when the
 * frame is gone or the snapshot belongs to another page (or is gone).
 */
export function setFrameSnapshot(
  project: ProjectDocAccessor,
  boardId: BoardId,
  frameId: NodeId,
  snapshotId: SnapshotId | null,
): boolean {
  return setFramesSnapshot(project, boardId, [frameId], snapshotId);
}

/**
 * Shows a snapshot (or the default state, null) in frames of one page, in one undo step. False,
 * changing nothing, when a frame is gone, the frames show different pages, or the snapshot
 * belongs to another page (or is gone).
 */
export function setFramesSnapshot(
  project: ProjectDocAccessor,
  boardId: BoardId,
  frameIds: readonly NodeId[],
  snapshotId: SnapshotId | null,
): boolean {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const frames = frameIds.flatMap((id) => {
    const node = nodes?.at(id);
    return node?.get("type") === "frame" ? [node] : [];
  });
  if (frames.length === 0 || frames.length !== frameIds.length) return false;
  const pageIds = new Set(frames.map((node) => node.y.get("pageId")));
  if (pageIds.size !== 1) return false;
  if (snapshotId !== null && !pageIds.has(readSnapshot(project, snapshotId)?.pageId)) return false;
  transact(project.doc, "user", () => {
    for (const node of frames) node.update({ snapshotId }, "user");
  });
  return true;
}

/**
 * The snapshot a frame shows: its `snapshotId` when that snapshot still exists and belongs to
 * `pageId`, null (the default state) otherwise.
 */
export function shownSnapshotId(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId | null | undefined,
  pageId: PageId,
): SnapshotId | null {
  if (!snapshotId) return null;
  return readSnapshot(project, snapshotId)?.pageId === pageId ? snapshotId : null;
}

type Target = { vid: string };

// Fallback-only targets (elements without a vid) have no vid to track: they are left out.
const isTarget = (value: unknown): value is Target =>
  typeof value === "object" && value !== null && "vid" in value && typeof value.vid === "string";

/**
 * The vid targets of an action: `target`, `from` and `to` of a drag, `for.target` of a wait.
 * Fallback-only targets are not among them.
 */
export function actionTargets(action: Action): Target[] {
  const fields = action as Record<string, unknown>;
  const waited = fields.for as { target?: unknown } | undefined;
  return [fields.target, fields.from, fields.to, waited?.target].filter(isTarget);
}

/**
 * Orphaned reference provider for snapshots (M2-17): actions of the page's snapshots whose target
 * is among the lost vids, one reference per action and lost vid (`id` is the snapshot id).
 */
export const snapshotOrphanProvider: OrphanRefProvider = {
  kind: "snapshot-action",
  subscribe(project, onChange) {
    project.snapshots.y.observeDeep(onChange);
    return () => {
      project.snapshots.y.unobserveDeep(onChange);
    };
  },
  find({ project, pageId, lostVids }) {
    const refs: OrphanedRef[] = [];
    for (const snapshot of readPageSnapshots(project, pageId as PageId)) {
      snapshot.actions.forEach((action, actionIndex) => {
        const vids = new Set(actionTargets(action).map((target) => target.vid));
        for (const vid of vids) {
          if (lostVids.has(vid)) {
            refs.push({ kind: "snapshot-action", id: snapshot.id, vid, actionIndex });
          }
        }
      });
    }
    return refs;
  },
};
