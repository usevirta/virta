import * as Y from "yjs";

/** Node types whose `text` is a Y.Text (see `NodeYShape`). */
const TEXT_TYPES: ReadonlySet<unknown> = new Set(["sticky", "text", "shape"]);

/**
 * Gives a sticky, text or shape node a Y.Text holding its plain (or missing) text. True when it
 * wrote one; a node that already has a Y.Text is left alone.
 */
function shareNodeText(node: Y.Map<unknown>): boolean {
  if (!TEXT_TYPES.has(node.get("type"))) return false;
  const stored: unknown = node.get("text");
  if (stored instanceof Y.Text) return false;
  node.set("text", new Y.Text(typeof stored === "string" ? stored : ""));
  return true;
}

function boardNodes(board: unknown): Y.Map<unknown>[] {
  const nodes: unknown = board instanceof Y.Map ? board.get("nodes") : null;
  if (!(nodes instanceof Y.Map)) return [];
  return [...nodes.values()].filter((node): node is Y.Map<unknown> => node instanceof Y.Map);
}

/**
 * Version 4 to 5: the text of sticky, text and shape nodes becomes a Y.Text, so collaborators
 * typing in the same node merge character by character instead of one overwriting the other.
 *
 * It runs on the server when the document loads, before any client edits: a single writer, so
 * every client binds to the same Y.Text. Converting on the clients instead would let two of them
 * create one each and lose the typing that went into the losing one. Running it again changes
 * nothing.
 */
export function migrateToV5(doc: Y.Doc): void {
  for (const board of doc.getMap("boards").values()) {
    for (const node of boardNodes(board)) shareNodeText(node);
  }
}

/**
 * Converts the plain texts a version 4 peer writes after the migration (an old tab, or edits it
 * queued offline) the way the migration does. Clients only read such a text and do not edit it,
 * so the server stays the only writer of the Y.Text. The server calls this once per loaded
 * project document, after migrating it.
 */
export function followLegacyNodeText(doc: Y.Doc): void {
  const boards = doc.getMap("boards");
  /** How far below `boards` a map is: 1 a board, 2 its nodes, 3 a node; 0 for anything else. */
  const levelOf = (target: unknown): number => {
    let level = 0;
    let at: unknown = target;
    while (at instanceof Y.Map && at !== boards && level < 4) {
      at = at.parent;
      level++;
    }
    return at === boards ? level : 0;
  };
  boards.observeDeep((events) => {
    const touched = new Set<Y.Map<unknown>>();
    for (const event of events) {
      const target: unknown = event.target;
      if (!(target instanceof Y.Map)) continue;
      const level = target === boards ? 0 : levelOf(target);
      if (target === boards || level === 1) {
        // A board added, or a board's nodes map replaced.
        const added =
          target === boards
            ? [...event.changes.keys.keys()].map((key): unknown => target.get(key))
            : [target];
        for (const board of added) for (const node of boardNodes(board)) touched.add(node);
      } else if (level === 2) {
        for (const key of event.changes.keys.keys()) {
          const node: unknown = target.get(key);
          if (node instanceof Y.Map) touched.add(node);
        }
      } else if (level === 3) {
        touched.add(target as Y.Map<unknown>);
      }
    }
    const pending = [...touched].filter(
      (node) => TEXT_TYPES.has(node.get("type")) && !(node.get("text") instanceof Y.Text),
    );
    if (pending.length === 0) return;
    doc.transact(() => {
      for (const node of pending) shareNodeText(node);
    }, "migration");
  });
}
