import { isWhiteboardType, nodeText } from "@virta/schema/ops";
import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import { useTextLock } from "../text-editing/cooperative-lock";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";

/** The cooperative lock of one node's text, as its renderer offers it (M8-07). */
export type TextEditLock = { begin: () => boolean; end: () => void };

/**
 * Which whiteboard node's text this client is editing in place: local view state, never in the
 * document. The node's renderer owns the cooperative lock: the editor opens only once the
 * renderer's `begin()` accepted it, and closing (or the renderer unmounting) calls `end()`.
 */
export type TextEditStore = {
  getSnapshot: () => NodeId | null;
  subscribe: (listener: () => void) => () => void;
  /**
   * Opens the editor of a node. A node whose renderer has not mounted yet (just created) opens
   * when it does. A lock held by someone else keeps it closed: the renderer shows the hint.
   */
  open: (id: NodeId) => void;
  /** Closes the editor; with an id, only when that node is the one being edited. */
  close: (id?: NodeId) => void;
  /** A renderer offers its node's lock; returns the function that withdraws it. */
  register: (id: NodeId, lock: TextEditLock) => () => void;
};

export function createTextEditStore(): TextEditStore {
  let editing: NodeId | null = null;
  let pending: NodeId | null = null;
  const locks = new Map<NodeId, TextEditLock>();
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  const finish = () => {
    if (editing === null) return false;
    locks.get(editing)?.end();
    editing = null;
    return true;
  };
  // A request that no renderer picked up in the same turn is stale (the node is gone).
  const expire = (id: NodeId) => {
    setTimeout(() => {
      if (pending === id && !locks.has(id)) pending = null;
    }, 0);
  };
  const start = (id: NodeId, lock: TextEditLock) => {
    if (!lock.begin()) return false;
    editing = id;
    return true;
  };
  return {
    getSnapshot: () => editing,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open(id) {
      if (editing === id) return;
      const closed = finish();
      const lock = locks.get(id);
      pending = lock ? null : id;
      const opened = lock ? start(id, lock) : false;
      if (closed || opened) emit();
    },
    close(id) {
      if (id !== undefined && editing !== id && pending !== id) return;
      pending = null;
      if (finish()) emit();
    },
    register(id, lock) {
      locks.set(id, lock);
      if (pending === id) {
        pending = null;
        if (start(id, lock)) emit();
      }
      return () => {
        if (locks.get(id) !== lock) return;
        locks.delete(id);
        const wasEditing = editing === id;
        // A renderer that remounts (the node was re-keyed after the CRDT insert) offers its
        // lock again right away: keep the request so the editor reopens instead of being lost.
        pending = wasEditing || pending === id ? id : null;
        if (pending === id) expire(id);
        if (wasEditing && finish()) emit();
      };
    },
  };
}

/**
 * Opens the in-place editor when the node is a sticky, text or shape (a double click on the
 * board); false for other nodes, so the caller can handle them (a frame enters edit mode). A
 * node whose text an old peer stored plain does not open until the server shares it (see
 * `nodeText`), so no edit can be lost.
 */
export function editNodeText(
  project: ProjectDocAccessor,
  boardId: BoardId,
  store: TextEditStore,
  id: NodeId,
): boolean {
  const type: unknown = project.boards.at(boardId)?.record("nodes")?.at(id)?.y.get("type");
  if (
    type === "connector" &&
    project.boards.at(boardId)?.record("nodes")?.at(id)?.y.get("locked") === true
  )
    return false;
  if (!isWhiteboardType(type) && type !== "connector") return false;
  if (nodeText(project, boardId, id)) store.open(id);
  return true;
}

export const TextEditContext = createContext<TextEditStore | null>(null);

const NO_SUBSCRIPTION = () => () => undefined;

/**
 * For a whiteboard node renderer: offers the node's cooperative lock to the text editor and says
 * whether its text is being edited here (the renderer then hides its own copy of the text).
 */
export function useNodeTextEdit(id: NodeId): boolean {
  const store = useContext(TextEditContext);
  const { begin, end } = useTextLock(id);
  useEffect(() => store?.register(id, { begin, end }), [store, id, begin, end]);
  return useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    () => store?.getSnapshot() === id,
  );
}
