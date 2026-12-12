import * as Y from "yjs";
import { gesturePreview } from "../nodes/node-preview";
import { connectorDraft } from "./connector-draft";

/*
 * What tells a connector to redraw. One watcher per board (its nodes map) serves every connector
 * drawn on it: it observes the map once, finds the node each change belongs to, and wakes only
 * the connectors that are that node or have an end attached to it. A gesture wakes only the
 * connectors hanging off the nodes it moves, and an end drag only the connector being edited, so
 * the cost of a change does not grow with the number of connectors on the board.
 */

type Entry = {
  id: string;
  /** The nodes this connector's ends are attached to, as last indexed. */
  ends: readonly string[];
  listeners: Set<() => void>;
};

type Watcher = {
  entries: Map<string, Entry>;
  /** Connectors by the node their ends are attached to. */
  byNode: Map<string, Set<Entry>>;
  /** Files the entry under the nodes its ends name now. */
  index: (entry: Entry) => void;
  stop: () => void;
};

const watchers = new WeakMap<Y.Map<unknown>, Watcher>();

/** The node ids the ends of a connector map name (unvalidated: only used to route wake-ups). */
function endIdsOf(connector: unknown): string[] {
  if (!(connector instanceof Y.Map)) return [];
  const ids: string[] = [];
  for (const key of ["start", "end"]) {
    const end: unknown = (connector as Y.Map<unknown>).get(key);
    const nodeId =
      typeof end === "object" && end !== null ? (end as { nodeId?: unknown }).nodeId : undefined;
    if (typeof nodeId === "string") ids.push(nodeId);
  }
  return ids;
}

/** The key, in the nodes map, of the node a changed shared type belongs to. */
function nodeKeyOf(nodes: Y.Map<unknown>, target: Y.AbstractType<unknown>): string | null {
  let type: Y.AbstractType<unknown> = target;
  while (type.parent !== null && type.parent !== nodes) type = type.parent;
  return type.parent === nodes ? (type._item?.parentSub ?? null) : null;
}

function createWatcher(nodes: Y.Map<unknown>): Watcher {
  const entries = new Map<string, Entry>();
  const byNode = new Map<string, Set<Entry>>();

  const index = (entry: Entry) => {
    for (const nodeId of entry.ends) byNode.get(nodeId)?.delete(entry);
    // Screen membership and section roles also determine the link label.
    const dependencies = new Set(endIdsOf(nodes.get(entry.id)));
    for (const id of dependencies) {
      const node = nodes.get(id);
      const parent: unknown = node instanceof Y.Map ? node.get("parentId") : null;
      if (typeof parent === "string") dependencies.add(parent);
    }
    entry.ends = [...dependencies];
    for (const nodeId of entry.ends) {
      const bucket = byNode.get(nodeId) ?? new Set<Entry>();
      bucket.add(entry);
      byNode.set(nodeId, bucket);
    }
  };

  const wake = (ids: Iterable<string | null | undefined>) => {
    const hit = new Set<Entry>();
    for (const id of ids) {
      if (id === null || id === undefined) continue;
      const own = entries.get(id);
      if (own) hit.add(own);
      for (const entry of byNode.get(id) ?? []) hit.add(entry);
    }
    for (const entry of hit) for (const listener of [...entry.listeners]) listener();
  };

  const onDeep = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    const changed = new Set<string>();
    for (const event of events) {
      if (event.target === nodes) {
        const keys: ReadonlySet<string> = (event as Y.YMapEvent<unknown>).keysChanged;
        for (const key of keys) changed.add(key);
        continue;
      }
      const key = nodeKeyOf(nodes, event.target);
      if (key !== null) changed.add(key);
    }
    const affected = new Set<Entry>();
    for (const id of changed) {
      const entry = entries.get(id);
      if (entry) affected.add(entry);
      for (const dependent of byNode.get(id) ?? []) affected.add(dependent);
    }
    for (const entry of affected) index(entry);
    wake(changed);
  };

  // A gesture moves the nodes in `from`: wake what hangs off them, and again when it ends.
  let moving: string[] = [];
  const onPreview = () => {
    const preview = gesturePreview.get();
    const next = preview ? [...preview.from.keys()] : [];
    wake([...moving, ...next]);
    moving = next;
  };
  let dragged: string | null = null;
  const onDraft = () => {
    const next = connectorDraft.get()?.id ?? null;
    wake([dragged, next]);
    dragged = next;
  };

  nodes.observeDeep(onDeep);
  const stopPreview = gesturePreview.subscribe(onPreview);
  const stopDraft = connectorDraft.subscribe(onDraft);
  return {
    entries,
    byNode,
    index,
    stop: () => {
      nodes.unobserveDeep(onDeep);
      stopPreview();
      stopDraft();
    },
  };
}

/**
 * Calls `onChange` whenever the drawing of connector `id` may have changed: its own map, a node
 * its ends are attached to (moved, resized, deleted, by anyone), a gesture moving one of them, or
 * a drag of one of its ends. Returns the function that stops watching.
 */
export function watchConnector(
  nodes: Y.Map<unknown>,
  id: string,
  onChange: () => void,
): () => void {
  let watcher = watchers.get(nodes);
  if (!watcher) {
    watcher = createWatcher(nodes);
    watchers.set(nodes, watcher);
  }
  const current = watcher;
  let entry = current.entries.get(id);
  if (!entry) {
    entry = { id, ends: [], listeners: new Set() };
    current.entries.set(id, entry);
    current.index(entry);
  }
  const own = entry;
  own.listeners.add(onChange);
  return () => {
    own.listeners.delete(onChange);
    if (own.listeners.size > 0) return;
    current.entries.delete(id);
    for (const nodeId of own.ends) current.byNode.get(nodeId)?.delete(own);
    if (current.entries.size === 0) {
      current.stop();
      watchers.delete(nodes);
    }
  };
}
