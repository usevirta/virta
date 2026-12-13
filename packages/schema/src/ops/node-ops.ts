import { z } from "zod";
import {
  addNode,
  newId,
  Node as NodeSchema,
  transact,
  type BoardId,
  type DocOrigin,
  type Node,
  type NodeId,
  type ProjectDocAccessor,
} from "../index";
import { disambiguateScreen, wireframeSection } from "../ydoc/wireframe-ops";
import { type Side } from "./connector-geometry";
import { createConnector, detachConnectorEnds, shiftFreeEnds } from "./connector-ops";
import { MAX_COORD, rotatePoint } from "./geometry";
import { readZOrder, writeZKeys, zKeysFor } from "./z-order";

/*
 * Node operations on the Yjs board. Operations default to one transaction with the `user` origin, so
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
export function subtree(project: ProjectDocAccessor, boardId: BoardId, rootIds: Iterable<NodeId>) {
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

/**
 * Z-order keys that stack `members` (each with its subtree, in their current order) right above
 * `containerId`, the container taking the place of the lowest member: the container and its
 * members form one contiguous block, so they move and reorder together. `containerId` may name a
 * node that does not exist yet (a new group or section). Only the keys of the block are written.
 */
export function blockKeys(
  project: ProjectDocAccessor,
  boardId: BoardId,
  containerId: NodeId,
  members: readonly NodeId[],
): Map<NodeId, string> {
  const order = readZOrder(project, boardId).filter((id) => id !== containerId);
  const inBlock = subtree(project, boardId, members);
  const block = order.filter((id) => inBlock.has(id));
  const first = order.findIndex((id) => inBlock.has(id));
  const rest = order.filter((id) => !inBlock.has(id));
  const at = first === -1 ? rest.length : order.slice(0, first).length;
  const next = [...rest.slice(0, at), containerId, ...block, ...rest.slice(at)];
  return zKeysFor(project, boardId, next, new Set([containerId, ...block]));
}

/** Adds a node on top of the board's z-order; the node is validated against the schema. */
export function createNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  node: Node,
  origin: DocOrigin = "user",
): Node {
  return addNode(project, boardId, node, origin);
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
  origin: DocOrigin = "user",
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
  transact(project.doc, origin, () => {
    for (const id of affected) {
      const node = nodes.at(id);
      const at = Position.safeParse({ x: node?.get("x"), y: node?.get("y") });
      if (node && at.success) node.update({ x: at.data.x + dx, y: at.data.y + dy }, origin);
      // A connector is drawn from its ends: the free ones move with it.
      if (node?.get("type") === "connector") shiftFreeEnds(nodes.y, node.y, dx, dy);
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
  origin: DocOrigin = "user",
): boolean {
  const node = nodesOf(project, boardId)?.at(id);
  if (!node) return false;
  const current = Position.safeParse({ x: node.get("x"), y: node.get("y") });
  if (!current.success) return false;
  return (
    moveNodes(
      project,
      boardId,
      [id],
      position.x - current.data.x,
      position.y - current.data.y,
      origin,
    ).length === 1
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
 * with what hangs off them (their stacking key goes with the node): votes, the
 * flows coming in or going out (and flows drawn by a removed connector) and the starting points
 * that use them (02 · Deletions). Connector ends attached to a removed node stay where they are
 * drawn, as free ends. It performs no lock checks: callers decide which nodes may go.
 */
function removeNodesFromBoard(
  project: ProjectDocAccessor,
  boardId: BoardId,
  removed: ReadonlySet<NodeId>,
  origin: DocOrigin = "user",
): void {
  const board = project.boards.at(boardId);
  if (!board) return;
  const gone: ReadonlySet<string> = removed;
  transact(project.doc, origin, () => {
    const nodes = board.record("nodes");
    const votes = board.object("voting")?.record("votes");
    if (nodes) detachConnectorEnds(nodes.y, gone);
    for (const id of nodes?.ids() ?? []) {
      const note = nodes?.at(id)?.y;
      if (!note || removed.has(id) || note.get("type") !== "sticky") continue;
      const target: unknown = note.get("annotates");
      if (typeof target !== "string" || !gone.has(target)) continue;
      const parent: unknown = note.get("parentId");
      if (typeof parent === "string" && gone.has(parent)) {
        const section = wireframeSection(note);
        if (section && !removed.has(section)) note.set("parentId", section);
        else note.delete("parentId");
      }
      note.delete("annotates");
    }
    for (const id of removed) {
      nodes?.delete(id, origin);
      if (votes?.has(id)) votes.delete(id, origin);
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
        flows?.delete(flowId, origin);
      }
    }
    const starts = board.record("startingPoints");
    for (const startId of starts?.ids() ?? []) {
      if (gone.has(String(starts?.at(startId)?.y.get("frameId")))) {
        starts?.delete(startId, origin);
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
  origin: DocOrigin = "user",
): NodeId[] {
  const removed = new Set(nodesDeletedBy(project, boardId, ids));
  if (removed.size === 0) return [];
  removeNodesFromBoard(project, boardId, removed, origin);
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
  const order = readZOrder(project, boardId);
  const from = order.indexOf(id);
  if (from === -1) return false;
  const last = order.length - 1;
  const to = {
    forward: Math.min(from + 1, last),
    backward: Math.max(from - 1, 0),
    front: last,
    back: 0,
  }[move];
  if (to === from) return false;
  const next = order.filter((entry) => entry !== id);
  next.splice(to, 0, id);
  // Only the node's own key changes (plus tied neighbours it must pass, see `keysFor`).
  transact(project.doc, "user", () => {
    writeZKeys(project, boardId, zKeysFor(project, boardId, next, new Set([id])), "user");
  });
  return true;
}

/** Where Cmd/Ctrl+D puts a copy relative to its original, in board units. */
export const DUPLICATE_OFFSET = { x: 10, y: 10 } as const;

/** `ids` without the ones that already sit inside the subtree of another id of the list. */
function topmost(project: ProjectDocAccessor, boardId: BoardId, ids: readonly NodeId[]): NodeId[] {
  const unique = [...new Set(ids)].filter((id) => nodesOf(project, boardId)?.has(id));
  return unique.filter(
    (id) => !unique.some((other) => other !== id && subtree(project, boardId, [other]).has(id)),
  );
}

/**
 * Copies nodes with their descendants, shifted by `offset`, in one transaction. Copies keep their
 * names and every other field, get new ids, and stack on top of the board in the order of the
 * originals; a copy of a nested node stays in the same parent. Connector ends that point at a
 * copied node follow the copy. Returns the ids of the copies of the requested nodes.
 */
export function duplicateNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  offset: { x: number; y: number } = DUPLICATE_OFFSET,
): NodeId[] {
  const nodes = nodesOf(project, boardId);
  if (!nodes) return [];
  const roots = topmost(project, boardId, ids);
  const members = subtree(project, boardId, roots);
  const copies = new Map<NodeId, NodeId>();
  for (const id of readZOrder(project, boardId)) {
    if (members.has(id)) copies.set(id, newId<"NodeId">());
  }
  const created: Node[] = [];
  for (const [id, copyId] of copies) {
    const parsed = NodeSchema.safeParse(nodes.get(id));
    if (!parsed.success) continue;
    const node = parsed.data;
    const parentId = node.parentId === undefined ? undefined : copies.get(node.parentId);
    const copy = {
      ...node,
      id: copyId,
      x: node.x + offset.x,
      y: node.y + offset.y,
      ...(node.type === "connector"
        ? {
            start: shiftEnd(node.start, offset, copies),
            end: shiftEnd(node.end, offset, copies),
          }
        : {}),
    };
    if (parentId !== undefined) copy.parentId = parentId;
    if (copy.type === "sticky" && copy.annotates)
      copy.annotates = copies.get(copy.annotates) ?? copy.annotates;
    created.push(copy);
  }
  if (created.length === 0) return [];
  transact(project.doc, "user", () => {
    for (const node of created) addNode(project, boardId, node, "user");
    for (const node of created)
      if (node.type === "shape" && node.screen) disambiguateScreen(project, boardId, node.id);
  });
  const made = new Set(created.map((node) => node.id));
  return roots.flatMap((id) => copies.get(id) ?? []).filter((id) => made.has(id));
}

function shiftEnd<E extends { nodeId?: string | undefined; x: number; y: number }>(
  end: E,
  offset: { x: number; y: number },
  copies: ReadonlyMap<NodeId, NodeId>,
): E {
  const target = end.nodeId === undefined ? undefined : copies.get(end.nodeId as NodeId);
  return {
    ...end,
    x: end.x + offset.x,
    y: end.y + offset.y,
    ...(target ? { nodeId: target } : {}),
  };
}

/** Smallest rectangle around the nodes' boxes, rotation included. */
function boundsOfBoxes(boxes: readonly (NodeRect & { rotation: number })[]): NodeRect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const box of boxes) {
    const angle = (box.rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(angle));
    const sin = Math.abs(Math.sin(angle));
    const w = box.w * cos + box.h * sin;
    const h = box.w * sin + box.h * cos;
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    left = Math.min(left, cx - w / 2);
    top = Math.min(top, cy - h / 2);
    right = Math.max(right, cx + w / 2);
    bottom = Math.max(bottom, cy + h / 2);
  }
  return Number.isFinite(left) ? { x: left, y: top, w: right - left, h: bottom - top } : null;
}

/**
 * Wraps the nodes in a new group sized to their bounds, in one transaction. The group goes where
 * the lowest member sits in the z-order, with its members (and their subtrees) stacked right above
 * it as one block; it takes the parent of the topmost member. Members of another parent, locked
 * nodes and nodes inside the selection's own subtrees are left out. Returns the group id, or null
 * when nothing can be grouped.
 */
export function groupNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
): NodeId | null {
  const nodes = nodesOf(project, boardId);
  if (!nodes) return null;
  const candidates = topmost(project, boardId, ids)
    .filter((id) => !isLocked(project, boardId, id))
    .flatMap((id) => {
      const parsed = NodeSchema.safeParse(nodes.get(id));
      return parsed.success ? [parsed.data] : [];
    });
  const order = readZOrder(project, boardId);
  const top = [...candidates].sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id))[0];
  if (!top) return null;
  const members = candidates.filter((node) => node.parentId === top.parentId);
  const bounds = boundsOfBoxes(members);
  if (!bounds) return null;
  const groupId = newId<"NodeId">();
  const group = NodeSchema.parse({
    id: groupId,
    type: "group",
    ...bounds,
    rotation: 0,
    locked: false,
    ...(top.parentId === undefined ? {} : { parentId: top.parentId }),
  });
  const keys = blockKeys(
    project,
    boardId,
    groupId,
    members.map((node) => node.id),
  );
  transact(project.doc, "user", () => {
    writeZKeys(project, boardId, keys, "user");
    nodes.set(groupId, { ...group, z: keys.get(groupId) }, "user");
    for (const member of members) nodes.at(member.id)?.set("parentId", groupId, "user");
  });
  return groupId;
}

/**
 * Dissolves groups: their children move up to the group's parent and the group node goes, in one
 * transaction. Nodes that are not groups and locked groups are ignored. Returns the freed children.
 */
export function ungroupNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
): NodeId[] {
  const nodes = nodesOf(project, boardId);
  if (!nodes) return [];
  const groups = [...new Set(ids)].filter(
    (id) => nodes.at(id)?.get("type") === "group" && !isLocked(project, boardId, id),
  );
  const freed: NodeId[] = [];
  transact(project.doc, "user", () => {
    for (const groupId of groups) {
      const parent = ParentId.safeParse(nodes.at(groupId)?.get("parentId"));
      const parentId = parent.success ? parent.data : undefined;
      for (const id of nodes.ids()) {
        const child = nodes.at(id);
        const link = ParentId.safeParse(child?.get("parentId"));
        if (!child || !link.success || link.data !== groupId) continue;
        child.update({ parentId } as Partial<Node>, "user");
        freed.push(id);
      }
    }
    removeNodesFromBoard(project, boardId, new Set(groups));
  });
  return freed;
}

/**
 * The node ids `deleteNodes` would remove for `ids`: unlocked ones with their subtree, and the
 * unlocked groups left without any member (a group has nothing to show on its own).
 */
export function nodesDeletedBy(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
): NodeId[] {
  const removed = subtree(
    project,
    boardId,
    ids.filter((id) => !isLocked(project, boardId, id)),
  );
  const nodes = nodesOf(project, boardId);
  const parentOf = (id: NodeId) => {
    const parent = ParentId.safeParse(nodes?.at(id)?.get("parentId"));
    return parent.success && parent.data !== undefined ? (parent.data as NodeId) : undefined;
  };
  // A note dropped inside its target survives a target deletion, unless the note or
  // its entire section was explicitly removed.
  const explicit = new Set(ids);
  for (const id of removed) {
    const note = nodes?.at(id)?.y;
    if (!note || explicit.has(id) || note.get("type") !== "sticky") continue;
    const target = ParentId.safeParse(note.get("annotates")).data;
    const section = wireframeSection(note);
    if (target && removed.has(target as NodeId) && section && !removed.has(section))
      removed.delete(id);
  }
  // Members of each group, indexed once.
  const membersOf = new Map<NodeId, NodeId[]>();
  for (const member of nodes?.ids() ?? []) {
    const parent = parentOf(member);
    if (parent === undefined) continue;
    const list = membersOf.get(parent);
    if (list) list.push(member);
    else membersOf.set(parent, [member]);
  }
  // Walk up from each removed node: its group goes too once every member is removed.
  const queue = [...removed];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const group = parentOf(id);
    if (group === undefined || removed.has(group)) continue;
    const node = nodes?.at(group);
    if (node?.get("type") !== "group" || isLocked(project, boardId, group)) continue;
    if ((membersOf.get(group) ?? []).every((member) => removed.has(member))) {
      removed.add(group);
      queue.push(group);
    }
  }
  return [...removed];
}

/** One transaction for a plus handle, including all descendants of the shape. */
export function connectedCopy(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  side: Side,
): { copyId: NodeId; connectorId: NodeId } | null {
  const nodes = nodesOf(project, boardId);
  const box = nodes?.get(id);
  if (!box || (box.type !== "shape" && box.type !== "sticky")) return null;
  const opposite = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;
  const horizontal = side === "left" || side === "right";
  const sign = side === "left" || side === "top" ? -1 : 1;
  const offset = rotatePoint(
    horizontal ? { x: (box.w + 96) * sign, y: 0 } : { x: 0, y: (box.h + 96) * sign },
    { x: 0, y: 0 },
    box.rotation,
  );
  for (const member of subtree(project, boardId, [id])) {
    const node = nodes?.get(member);
    if (
      !node ||
      node.locked ||
      Math.abs(node.x + offset.x) > MAX_COORD ||
      Math.abs(node.y + offset.y) > MAX_COORD
    )
      return null;
  }
  let result: { copyId: NodeId; connectorId: NodeId } | undefined;
  transact(project.doc, "user", () => {
    const [copyId] = duplicateNodes(project, boardId, [id], offset);
    if (!copyId) return;
    const connector = createConnector(project, boardId, {
      start: { nodeId: id, anchor: side, x: 0, y: 0 },
      end: { nodeId: copyId, anchor: opposite[side], x: 0, y: 0 },
    });
    result = { copyId, connectorId: connector.id };
  });
  return result ?? null;
}
