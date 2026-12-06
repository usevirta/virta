import * as Y from "yjs";
import { ZKey } from "../doc/nodes";
import type { BoardId, DocOrigin, NodeId, ProjectDocAccessor } from "../index";

/*
 * Stacking order of a board (02 · schema version 4). Every node carries a fractional order key
 * `z` in its own map (base-62 digits read as a fraction, compared as plain strings); the board's
 * z-order is its nodes sorted by `(z, id)` (last = on top). A key exists strictly between any two
 * different keys, so a move writes only the `z` of the moved nodes and concurrent edits merge
 * field by field (last writer wins per node): a node can never be listed twice, a deleted node
 * takes its key with it, and a live node is always listed.
 *
 * Every key a peer writes carries its Yjs client id, and the nodes of one move share one prefix:
 * two peers placing nodes in the same gap get different keys, and the blocks they move (a layer
 * with its descendants) never interleave. Equal keys only come from data written badly; a move
 * that must pass between them also re-keys the tied neighbours above it, and nothing else.
 */

const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;
/** Digits of a client id (32 bits fit in 6 base-62 digits); a fixed width, so no tag prefixes another. */
const TAG_WIDTH = 6;

const digit = (char: string | undefined) => (char === undefined ? 0 : DIGITS.indexOf(char));

function encode(value: number, width: number): string {
  let out = "";
  for (let index = 0, rest = value; index < width; index++, rest = Math.floor(rest / BASE)) {
    out = (DIGITS[rest % BASE] ?? "0") + out;
  }
  return out;
}

/**
 * A key strictly between `low` and `high` ("" = bottom, null = top; `low` < `high`) that is not a
 * prefix of `high`, so every extension of it lies strictly between them too.
 */
function midpoint(low: string, high: string | null): string {
  if (high !== null) {
    let shared = 0;
    while (shared < high.length && (low[shared] ?? "0") === high[shared]) shared++;
    if (shared > 0) {
      return high.slice(0, shared) + midpoint(low.slice(shared), high.slice(shared));
    }
  }
  const from = digit(low[0]);
  const to = high === null ? BASE : digit(high[0]);
  if (to - from > 1) return DIGITS[Math.round((from + to) / 2)] ?? "V";
  return (DIGITS[from] ?? "0") + midpoint(low.slice(1), null);
}

/**
 * `count` increasing keys strictly between `low` and `high`, sharing the prefix
 * `midpoint + tag`: blocks placed in the same gap with different tags never interleave.
 */
export function keysBetween(
  low: string,
  high: string | null,
  count: number,
  tag: string,
): string[] {
  const prefix = midpoint(low, high) + tag;
  let width = 0;
  for (let span = 1; span < count; span *= BASE) width++;
  // The last digit is never the smallest one (see `ZKey`).
  return Array.from({ length: count }, (_, index) => `${prefix}${encode(index, width)}V`);
}

/** The tag every key written by this document's client carries. */
export const zTag = (doc: Y.Doc) => encode(doc.clientID, TAG_WIDTH);

/** The key of a node map; "" (bottom) when it has none or a peer wrote it badly. */
export function zOf(node: unknown): string {
  const z: unknown = node instanceof Y.Map ? node.get("z") : undefined;
  return ZKey.safeParse(z).success ? (z as string) : "";
}

const byKey = (a: { id: string; z: string }, b: { id: string; z: string }) =>
  a.z < b.z ? -1 : a.z > b.z ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Ids of a nodes map in z-order (first = bottom, last = on top). */
export function orderOf(nodes: Y.Map<unknown>): string[] {
  return [...nodes.entries()]
    .map(([id, node]) => ({ id, z: zOf(node) }))
    .sort(byKey)
    .map(({ id }) => id);
}

/**
 * Keys that make a nodes map read `next` (every node, in the wanted order) when the nodes of
 * `moved`, contiguous in `next`, take the gap between their new neighbours. Only the moved nodes
 * get a key, plus the neighbours above them whose key ties with the one below (bad data). Ids in
 * `moved` may name nodes not created yet (a new group).
 */
export function keysFor(
  nodes: Y.Map<unknown> | undefined,
  next: readonly string[],
  moved: ReadonlySet<string>,
  tag: string,
): Map<string, string> {
  const keys = new Map<string, string>();
  const first = next.findIndex((id) => moved.has(id));
  if (first === -1) return keys;
  const key = (index: number) => zOf(nodes?.get(next[index] ?? ""));
  const low = first === 0 ? "" : key(first - 1);
  let end = first + next.filter((id) => moved.has(id)).length;
  while (end < next.length && key(end) <= low) end++;
  const ids = next.slice(first, end);
  const z = keysBetween(low, end < next.length ? key(end) : null, ids.length, tag);
  ids.forEach((id, index) => keys.set(id, z[index] ?? ""));
  return keys;
}

function nodesOf(project: ProjectDocAccessor, boardId: BoardId) {
  return project.boards.at(boardId)?.record("nodes");
}

/** The stored key of a node; "" (below every valid key) when it has none or it is invalid. */
export function readZ(project: ProjectDocAccessor, boardId: BoardId, id: NodeId): string {
  return zOf(nodesOf(project, boardId)?.y.get(id));
}

/** Node ids of a board in z-order (first = bottom, last = on top). */
export function readZOrder(project: ProjectDocAccessor, boardId: BoardId): NodeId[] {
  const nodes = nodesOf(project, boardId);
  return nodes ? (orderOf(nodes.y) as NodeId[]) : [];
}

/** `keysFor` on a board, with the keys tagged by this peer. */
export function zKeysFor(
  project: ProjectDocAccessor,
  boardId: BoardId,
  next: readonly NodeId[],
  moved: ReadonlySet<NodeId>,
): Map<NodeId, string> {
  return keysFor(nodesOf(project, boardId)?.y, next, moved, zTag(project.doc)) as Map<
    NodeId,
    string
  >;
}

/** Writes keys from `zKeysFor` to the nodes that exist and whose key changes. */
export function writeZKeys(
  project: ProjectDocAccessor,
  boardId: BoardId,
  keys: ReadonlyMap<NodeId, string>,
  origin: DocOrigin,
): void {
  const nodes = nodesOf(project, boardId);
  for (const [id, z] of keys) {
    const node = nodes?.at(id);
    if (node && node.get("z") !== z) node.set("z", z, origin);
  }
}
