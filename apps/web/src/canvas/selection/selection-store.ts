import type { NodeId } from "@virta/schema";

/**
 * The ids selected on the board, in the order they were added. Local editor state, never in Yjs
 * (it is shared with collaborators as awareness in M8). The snapshot is replaced on every change
 * and keeps its identity otherwise, so it fits `useSyncExternalStore`.
 */
export type SelectionStore = {
  getSnapshot: () => readonly NodeId[];
  subscribe: (listener: () => void) => () => void;
  has: (id: NodeId) => boolean;
  /** Replaces the selection. */
  set: (ids: readonly NodeId[]) => void;
  /** Adds the id when absent, removes it when present. */
  toggle: (id: NodeId) => void;
  add: (ids: readonly NodeId[]) => void;
  clear: () => void;
};

const EMPTY: readonly NodeId[] = [];

function sameIds(a: readonly NodeId[], b: readonly NodeId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

export function createSelectionStore(initial: readonly NodeId[] = EMPTY): SelectionStore {
  let ids: readonly NodeId[] = [...new Set(initial)];
  const listeners = new Set<() => void>();

  const replace = (next: readonly NodeId[]) => {
    const unique = next.length === 0 ? EMPTY : [...new Set(next)];
    if (sameIds(ids, unique)) return;
    ids = unique;
    for (const listener of [...listeners]) listener();
  };

  return {
    getSnapshot: () => ids,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    has: (id) => ids.includes(id),
    set: replace,
    toggle: (id) => {
      replace(ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id]);
    },
    add: (more) => {
      replace([...ids, ...more]);
    },
    clear: () => {
      replace(EMPTY);
    },
  };
}
