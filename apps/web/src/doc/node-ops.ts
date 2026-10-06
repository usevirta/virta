import {
  addNode,
  transact,
  type BoardId,
  type Node,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { z } from "zod";

/*
 * Node operations on the Yjs board. Every operation is one transaction with the `user` origin, so
 * the undo manager records it as one step. Nodes come from peers: fields are validated on read.
 * `locked` is the layout lock (02): a locked node cannot be moved, resized, rotated or deleted
 * directly; its z-order and other fields stay editable.
 */

const Position = z.object({ x: z.number(), y: z.number() });
const Geometry = Position.extend({ w: z.number(), h: z.number() });
const Locked = z.boolean();
const ParentId = z.string().optional();
const FrameRef = z.object({ frameId: z.string() });

function nodesOf(project: ProjectDocAccessor, boardId: BoardId) {
  return project.boards.at(boardId)?.record("nodes");
}

function isLocked(project: ProjectDocAccessor, boardId: BoardId, id: NodeId): boolean {
  const locked = Locked.safeParse(nodesOf(project, boardId)?.at(id)?.get("locked"));
  return locked.success && locked.data;
}

/** The node and everything below it by `parentId` (sections, groups, containers). */
function subtree(project: ProjectDocAccessor, boardId: BoardId, rootIds: Iterable<NodeId>) {
  const nodes = nodesOf(project, boardId);
  const children = new Map<string, NodeId[]>();
  for (const id of nodes?.ids() ?? []) {
    const parent = ParentId.safeParse(nodes?.at(id)?.get("parentId"));
    if (!parent.success || parent.data === undefined) continue;
    children.set(parent.data, [...(children.get(parent.data) ?? []), id]);
  }
  const found = new Set<NodeId>();
  const queue = [...rootIds];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (found.has(id) || !nodes?.has(id)) continue;
    found.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return found;
}

/** Adds a node on top of the board's z-order; the node is validated against the schema. */
export function createNode(project: ProjectDocAccessor, boardId: BoardId, node: Node): Node {
  return addNode(project, boardId, node, "user");
}

/**
 * Moves nodes by a delta, together with their descendants. A node whose subtree holds a locked
 * node stays where it is. Returns the ids that were requested and moved.
 */
export function moveNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  dx: number,
  dy: number,
): NodeId[] {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return [];
  const nodes = nodesOf(project, boardId);
  if (!nodes) return [];
  const moving = ids.filter((id) => {
    if (!nodes.has(id)) return false;
    return ![...subtree(project, boardId, [id])].some((member) =>
      isLocked(project, boardId, member),
    );
  });
  const affected = subtree(project, boardId, moving);
  transact(project.doc, "user", () => {
    for (const id of affected) {
      const node = nodes.at(id);
      const at = Position.safeParse({ x: node?.get("x"), y: node?.get("y") });
      if (node && at.success) node.update({ x: at.data.x + dx, y: at.data.y + dy }, "user");
    }
  });
  return moving;
}

/** Moves one node (and its descendants) to a position; false when it is missing or locked. */
export function moveNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  position: { x: number; y: number },
): boolean {
  const node = nodesOf(project, boardId)?.at(id);
  if (!node) return false;
  const current = Position.safeParse({ x: node.get("x"), y: node.get("y") });
  if (!current.success) return false;
  return (
    moveNodes(project, boardId, [id], position.x - current.data.x, position.y - current.data.y)
      .length === 1
  );
}

export type NodeRect = { x: number; y: number; w: number; h: number };

/** Sets position and size (a resize from a left or top handle moves the origin too). */
export function resizeNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  rect: NodeRect,
): boolean {
  const node = nodesOf(project, boardId)?.at(id);
  if (!node || isLocked(project, boardId, id)) return false;
  const next = Geometry.safeParse(rect);
  if (!next.success || !Object.values(next.data).every(Number.isFinite)) return false;
  node.update(
    { x: next.data.x, y: next.data.y, w: Math.max(0, next.data.w), h: Math.max(0, next.data.h) },
    "user",
  );
  return true;
}

/** Sets the rotation in degrees; false when the node is missing or locked. */
export function rotateNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  rotation: number,
): boolean {
  const node = nodesOf(project, boardId)?.at(id);
  if (!node || !Number.isFinite(rotation) || isLocked(project, boardId, id)) return false;
  node.set("rotation", rotation, "user");
  return true;
}

/** Whether a stored flow endpoint points at one of `frames`. */
function touches(value: unknown, frames: ReadonlySet<string>): boolean {
  const ref = FrameRef.safeParse(value);
  return ref.success && frames.has(ref.data.frameId);
}

/**
 * Internal cascade primitive, deliberately not exported: it removes nodes from a board together
 * with what hangs off them: their z-order entries, votes, the
 * flows coming in or going out (and flows drawn by a removed connector) and the starting points
 * that use them (02 · Deletions). It performs no lock checks: callers decide which nodes may go.
 */
function removeNodesFromBoard(
  project: ProjectDocAccessor,
  boardId: BoardId,
  removed: ReadonlySet<NodeId>,
): void {
  const board = project.boards.at(boardId);
  if (!board) return;
  const gone: ReadonlySet<string> = removed;
  transact(project.doc, "user", () => {
    const nodes = board.record("nodes");
    const votes = board.object("voting")?.record("votes");
    for (const id of removed) {
      nodes?.delete(id, "user");
      if (votes?.has(id)) votes.delete(id, "user");
    }
    const zOrder = board.list("zOrder");
    if (zOrder) {
      const items = zOrder.toArray();
      for (let index = items.length - 1; index >= 0; index--) {
        const item = items[index];
        if (item !== undefined && gone.has(item)) zOrder.delete(index, 1, "user");
      }
    }
    const flows = board.record("flows");
    for (const flowId of flows?.ids() ?? []) {
      const flow = flows?.at(flowId)?.y;
      const connector = z.string().safeParse(flow?.get("wireframeConnectorId"));
      if (
        touches(flow?.get("from"), gone) ||
        touches(flow?.get("to"), gone) ||
        (connector.success && gone.has(connector.data))
      ) {
        flows?.delete(flowId, "user");
      }
    }
    const starts = board.record("startingPoints");
    for (const startId of starts?.ids() ?? []) {
      if (gone.has(String(starts?.at(startId)?.y.get("frameId")))) {
        starts?.delete(startId, "user");
      }
    }
  });
}

/**
 * Deletes nodes with their descendants and attached flows, starting points and votes, in one
 * transaction (one undo step). Locked nodes are skipped. Returns every node id that was removed.
 */
export function deleteNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
): NodeId[] {
  const deletable = ids.filter((id) => !isLocked(project, boardId, id));
  const removed = subtree(project, boardId, deletable);
  if (removed.size === 0) return [];
  removeNodesFromBoard(project, boardId, removed);
  return [...removed];
}

/**
 * Removes nodes and their whole subtree with the full cascade, ignoring layout locks. Only for
 * deleting a page: its frames must go even when locked, because the page they show is gone.
 * Everything else must use `deleteNodes`, which skips locked nodes. Returns the removed ids.
 */
export function removeSubtreesBypassingLocks(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
): NodeId[] {
  const removed = subtree(project, boardId, ids);
  if (removed.size === 0) return [];
  removeNodesFromBoard(project, boardId, removed);
  return [...removed];
}

export type ReorderMove = "forward" | "backward" | "front" | "back";

/** Moves a node in the board's z-order (last = on top); false when there is nothing to change. */
export function reorderNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  move: ReorderMove,
): boolean {
  const zOrder = project.boards.at(boardId)?.list("zOrder");
  if (!zOrder) return false;
  const from = zOrder.indexOf(id);
  if (from === -1) return false;
  const last = zOrder.length - 1;
  const to = {
    forward: Math.min(from + 1, last),
    backward: Math.max(from - 1, 0),
    front: last,
    back: 0,
  }[move];
  if (to === from) return false;
  transact(project.doc, "user", () => {
    zOrder.delete(from, 1, "user");
    zOrder.insert(to, [id], "user");
  });
  return true;
}
