import {
  addBoard,
  BoardId,
  newId,
  transact,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { z } from "zod";
import { readBoards } from "../features/editor/boards";

/*
 * Board and layer operations on the project document. Each one is a single transaction with the
 * `user` origin, so the undo manager records it as one step.
 *
 * Board order is a fractional index: a board moved between two neighbours takes the midpoint of
 * their orders and writes only its own field, so two people reordering different boards never
 * overwrite each other. When the gap is too small to split, the boards are renumbered 0..n-1 in
 * the same transaction. Equal orders (concurrent creates) sort by id, see `readBoards`.
 */

export const MAX_NAME_LENGTH = 80;

/** Below this gap a midpoint is no longer reliably between its neighbours. */
const MIN_ORDER_GAP = 1e-6;

function cleanName(name: string): string | null {
  const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
  return trimmed === "" ? null : trimmed;
}

/** A name for the next board that no existing board uses: "Board 2", "Board 3", ... */
export function nextBoardName(project: ProjectDocAccessor): string {
  const taken = new Set(readBoards(project).map((board) => board.name));
  for (let n = taken.size + 1; ; n++) {
    if (!taken.has(`Board ${n}`)) return `Board ${n}`;
  }
}

/** Adds an empty board after the last one. A blank name falls back to the next free "Board N". */
export function createBoard(project: ProjectDocAccessor, name?: string): BoardId {
  const boards = readBoards(project);
  const last = boards[boards.length - 1];
  const id = BoardId.parse(newId());
  addBoard(
    project,
    {
      id,
      name: cleanName(name ?? "") ?? nextBoardName(project),
      order: last === undefined ? 0 : Math.floor(last.order) + 1,
      nodes: {},
      zOrder: [],
      flows: {},
      startingPoints: {},
    },
    "user",
  );
  return id;
}

/**
 * Well-known id of the board created for a project that has none. Peers that both observe an empty
 * project write the same map key, so their concurrent creations merge into a single board.
 */
export const DEFAULT_BOARD_ID = BoardId.parse("defaultboard");

/**
 * Creates "Board 1" when the project has no board at all (for instance after two peers deleted
 * the last two boards at the same time). Returns false when a board already exists.
 */
export function ensureBoard(project: ProjectDocAccessor): boolean {
  if (project.boards.ids().length > 0) return false;
  addBoard(
    project,
    {
      id: DEFAULT_BOARD_ID,
      name: "Board 1",
      order: 0,
      nodes: {},
      zOrder: [],
      flows: {},
      startingPoints: {},
    },
    "user",
  );
  return true;
}

/** Renames a board; false when the board is gone or the name is blank. */
export function renameBoard(project: ProjectDocAccessor, id: BoardId, name: string): boolean {
  const board = project.boards.at(id);
  const next = cleanName(name);
  if (!board || next === null) return false;
  board.set("name", next, "user");
  return true;
}

/**
 * Moves a board to a position of the ordered list (0 = first). Returns false when the board is
 * missing or already there.
 */
export function reorderBoard(project: ProjectDocAccessor, id: BoardId, toIndex: number): boolean {
  const boards = readBoards(project);
  const from = boards.findIndex((board) => board.id === id);
  if (from === -1) return false;
  const others = boards.filter((board) => board.id !== id);
  const to = Math.min(Math.max(Math.trunc(toIndex), 0), others.length);
  if (to === from) return false;
  const before = others[to - 1]?.order;
  const after = others[to]?.order;
  const order =
    before !== undefined && after !== undefined
      ? (before + after) / 2
      : before !== undefined
        ? Math.floor(before) + 1
        : after !== undefined
          ? Math.ceil(after) - 1
          : 0;
  const board = project.boards.at(id);
  if (!board) return false;
  const roomy =
    (before === undefined || order - before >= MIN_ORDER_GAP) &&
    (after === undefined || after - order >= MIN_ORDER_GAP);
  transact(project.doc, "user", () => {
    if (roomy) {
      board.set("order", order, "user");
      return;
    }
    const sequence = [...others.slice(0, to), boards[from], ...others.slice(to)];
    sequence.forEach((entry, index) => {
      if (entry) project.boards.at(entry.id)?.set("order", index, "user");
    });
  });
  return true;
}

/**
 * Deletes a board with everything in it (nodes, z-order, flows, starting points, votes live inside
 * the board entry, so they go with it) in one undoable step. The last board cannot be deleted:
 * returns false then, and when the board does not exist.
 */
export function deleteBoard(project: ProjectDocAccessor, id: BoardId): boolean {
  const boards = readBoards(project);
  if (boards.length <= 1 || !boards.some((board) => board.id === id)) return false;
  project.boards.delete(id, "user");
  return true;
}

/* ---------- Layers ---------- */

const ParentId = z.string().optional().catch(undefined);

function nodeOf(project: ProjectDocAccessor, boardId: BoardId, id: NodeId) {
  return project.boards.at(boardId)?.record("nodes")?.at(id);
}

/** Sets or clears (blank) the layer name; false when the node is missing. */
export function renameNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  name: string,
): boolean {
  const node = nodeOf(project, boardId, id);
  if (!node) return false;
  node.set("name", cleanName(name) ?? undefined, "user");
  return true;
}

/** Turns the layout lock of a node on or off; false when the node is missing. */
export function setNodeLocked(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  locked: boolean,
): boolean {
  const node = nodeOf(project, boardId, id);
  if (!node) return false;
  node.set("locked", locked, "user");
  return true;
}

/** The node and its descendants by `parentId`, in z-order. */
function blockOf(project: ProjectDocAccessor, boardId: BoardId, id: NodeId): NodeId[] {
  const board = project.boards.at(boardId);
  const nodes = board?.record("nodes");
  const order = board?.list("zOrder")?.toArray() ?? [];
  const members = new Set<string>([id]);
  // One pass per level is enough: repeat until nothing new joins (z-order is not parent-first).
  for (let grew = true; grew;) {
    grew = false;
    for (const candidate of order) {
      if (members.has(candidate)) continue;
      const parent = ParentId.parse(nodes?.at(candidate)?.get("parentId"));
      if (parent !== undefined && members.has(parent)) {
        members.add(candidate);
        grew = true;
      }
    }
  }
  return order.filter((entry) => members.has(entry));
}

/**
 * Moves a layer next to a sibling (same `parentId`): `above` puts it in front of the target
 * (higher z), otherwise behind. The node travels with its descendants as one block, so the tree
 * and the stacking order stay consistent. Locked nodes can be reordered (spec 03). Returns false
 * when nothing changes or the two are not siblings.
 */
export function moveLayer(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  targetId: NodeId,
  place: "above" | "below",
): boolean {
  const board = project.boards.at(boardId);
  const zOrder = board?.list("zOrder");
  const nodes = board?.record("nodes");
  if (!zOrder || !nodes || id === targetId) return false;
  const parentOf = (node: NodeId) => ParentId.parse(nodes.at(node)?.get("parentId"));
  if (!nodes.has(id) || !nodes.has(targetId) || parentOf(id) !== parentOf(targetId)) return false;

  const moving = blockOf(project, boardId, id);
  if (moving.includes(targetId)) return false;
  const current = zOrder.toArray();
  const rest = current.filter((entry) => !moving.includes(entry));
  const targetBlock = blockOf(project, boardId, targetId).filter((entry) => rest.includes(entry));
  const anchor =
    place === "above"
      ? rest.lastIndexOf(targetBlock[targetBlock.length - 1] ?? targetId) + 1
      : rest.indexOf(targetBlock[0] ?? targetId);
  const next = [...rest.slice(0, anchor), ...moving, ...rest.slice(anchor)];
  if (next.every((entry, index) => entry === current[index])) return false;

  // Only the moved entries are touched, so concurrent edits of other layers merge cleanly.
  transact(project.doc, "user", () => {
    for (let index = current.length - 1; index >= 0; index--) {
      const entry = current[index];
      if (entry !== undefined && moving.includes(entry)) zOrder.delete(index, 1, "user");
    }
    zOrder.insert(anchor, moving, "user");
    // Concurrent moves of one layer can leave it listed twice: keep the first occurrence.
    const after = zOrder.toArray();
    for (let index = after.length - 1; index >= 0; index--) {
      const entry = after[index];
      if (entry === undefined) continue;
      if (after.indexOf(entry) < index) zOrder.delete(index, 1, "user");
    }
  });
  return true;
}
