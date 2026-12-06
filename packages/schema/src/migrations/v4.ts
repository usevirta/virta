import * as Y from "yjs";
import { keysBetween, keysFor, orderOf, zOf, zTag } from "../ops/z-order";

const LEGACY = "zOrder";

function nodeMaps(board: Y.Map<unknown>): Map<string, Y.Map<unknown>> {
  const all = new Map<string, Y.Map<unknown>>();
  const nodes: unknown = board.get("nodes");
  if (nodes instanceof Y.Map) {
    for (const [id, node] of nodes.entries()) if (node instanceof Y.Map) all.set(id, node);
  }
  return all;
}

/**
 * Keys one board. A board none of whose nodes has a key yet takes its order from the legacy
 * array: the first occurrence of each id that still has a node, then the nodes missing from it in
 * id order. Otherwise (already migrated) only nodes without a key get one, on top in id order.
 */
function keyBoard(board: Y.Map<unknown>): void {
  const all = nodeMaps(board);
  const legacy: unknown = board.get(LEGACY);
  const keyed = [...all.values()].some((node) => zOf(node) !== "");
  const order: string[] = [];
  if (!keyed && legacy instanceof Y.Array) {
    for (const id of legacy.toArray() as unknown[]) {
      if (typeof id === "string" && all.has(id) && !order.includes(id)) order.push(id);
    }
  }
  const missing = [...all.keys()].filter((id) => zOf(all.get(id)) === "" && !order.includes(id));
  const ids = [...order, ...missing.sort()];
  let top = "";
  for (const node of all.values()) if (zOf(node) > top) top = zOf(node);
  keysBetween(top, null, ids.length, "").forEach((z, index) => {
    all.get(ids[index] ?? "")?.set("z", z);
  });
}

/**
 * Version 3 to 4: the stacking order of a board moves from the `zOrder` array of node ids to a
 * fractional key `z` on each node. Rewriting the array (delete and reinsert) could list a layer
 * twice after concurrent moves, lose one, or bring back a deleted node; a key per node cannot.
 *
 * The old order is kept (see `keyBoard`), so running it again changes nothing. The array itself
 * stays: a peer still on version 3 may write to it later, see `followLegacyZOrder`.
 */
export function migrateToV4(doc: Y.Doc): void {
  for (const board of doc.getMap("boards").values()) {
    if (board instanceof Y.Map) keyBoard(board);
  }
}

/**
 * Applies late writes of version 3 peers to the keys. Such a peer (an old tab, or edits it queued
 * offline) still orders layers through the board's `zOrder` array, and the collab server applies
 * whatever it sends, also after the migration: the schema version guard only protects
 * `meta.schemaVersion`. Without this its moves would be lost, since version 4 reads only keys.
 *
 * Each id an update inserts into an array (a version 3 move deletes the id and inserts it again;
 * a new node is pushed) is placed in the keyed order right above the nearest live id listed below
 * it, at the bottom when there is none, or on top when no live id is listed above it. Only the
 * keys of those nodes are written (`keysFor`), so no layer is lost or listed twice. A board a
 * version 3 peer adds is keyed like the migration does. The server calls this once per loaded
 * project document, after migrating it.
 */
export function followLegacyZOrder(doc: Y.Doc): void {
  const boards = doc.getMap("boards");
  boards.observeDeep((events) => {
    const moves: { board: Y.Map<unknown>; inserts: Insert[] }[] = [];
    const added: Y.Map<unknown>[] = [];
    for (const event of events) {
      if (event.target === boards) {
        for (const [key, change] of event.changes.keys) {
          const board = boards.get(key);
          if (change.action !== "delete" && board instanceof Y.Map) added.push(board);
        }
        continue;
      }
      const list: unknown = event.target;
      const board: unknown = list instanceof Y.Array ? list.parent : null;
      if (!(list instanceof Y.Array) || !(board instanceof Y.Map) || board.parent !== boards) {
        continue;
      }
      if (board.get(LEGACY) !== list) continue;
      const inserts: Insert[] = [];
      let position = 0;
      for (const change of event.changes.delta) {
        if (change.retain !== undefined) position += change.retain;
        if (!Array.isArray(change.insert)) continue;
        for (const id of change.insert as unknown[]) {
          if (typeof id === "string") inserts.push({ position, id });
          position++;
        }
      }
      moves.push({ board, inserts });
    }
    if (moves.length === 0 && added.length === 0) return;
    doc.transact(() => {
      for (const board of added) keyBoard(board);
      for (const { board, inserts } of moves) placeLegacyInserts(board, inserts, zTag(doc));
    }, "migration");
  });
}

/** An id a remote update inserted into a legacy array, at its position after the update. */
type Insert = { position: number; id: string };

/** Places the ids inserted into a board's legacy array, in array order (see `followLegacyZOrder`). */
function placeLegacyInserts(board: Y.Map<unknown>, inserts: Insert[], tag: string): void {
  const nodes: unknown = board.get("nodes");
  const legacy: unknown = board.get(LEGACY);
  if (!(nodes instanceof Y.Map) || !(legacy instanceof Y.Array)) return;
  const list = legacy.toArray() as unknown[];
  const live = (value: unknown, id: string): value is string =>
    typeof value === "string" && value !== id && nodes.has(value);
  for (const { position, id } of inserts) {
    if (!nodes.has(id)) continue;
    const below = list
      .slice(0, position)
      .reverse()
      .find((value) => live(value, id));
    const hasAbove = list.slice(position + 1).some((value) => live(value, id));
    const current = orderOf(nodes);
    const rest = current.filter((other) => other !== id);
    const at = !hasAbove ? rest.length : below === undefined ? 0 : rest.indexOf(below) + 1;
    const next = [...rest.slice(0, at), id, ...rest.slice(at)];
    if (next.every((other, index) => other === current[index])) continue;
    for (const [other, z] of keysFor(nodes, next, new Set([id]), tag)) {
      const node: unknown = nodes.get(other);
      if (node instanceof Y.Map && node.get("z") !== z) node.set("z", z);
    }
  }
}
