import { readTokenSet } from "@virta/tokens";
import { useMemo, useSyncExternalStore } from "react";
import type { ProjectDocAccessor, TokenSet } from "@virta/schema";

type Store = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => TokenSet;
};

/**
 * The normalized token set of the project (peer states merged, cycles broken), recomputed once
 * per document change and shared by every component that reads it.
 */
function createStore(project: ProjectDocAccessor): Store {
  let cached: TokenSet | null = null;
  const listeners = new Set<() => void>();
  const handler = () => {
    cached = null;
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (onChange) => {
      if (listeners.size === 0) project.tokens.y.observeDeep(handler);
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) project.tokens.y.unobserveDeep(handler);
      };
    },
    getSnapshot: () => {
      cached ??= readTokenSet(project).tokens;
      return cached;
    },
  };
}

export function useTokenSet(project: ProjectDocAccessor): TokenSet {
  const store = useMemo(() => createStore(project), [project]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
