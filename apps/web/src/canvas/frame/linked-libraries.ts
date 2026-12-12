import { useSyncExternalStore } from "react";
import type { Component, ComponentSource, ProjectDocAccessor } from "@virta/schema";

/** A master of a linked workspace library, at the version the project reads it at (M5-12). */
export type LinkedComponent = Component & ComponentSource;

/**
 * What the project reads of its linked workspace libraries (07 · Global library): their
 * components and their token sets (as stored, normalized by readers), read-only. Loaded from the
 * API while the editor is open (`LinkedLibrariesLoader`), and shared by every frame.
 */
export type LinkedLibraries = {
  components: readonly LinkedComponent[];
  tokens: readonly unknown[];
};

export const NO_LINKED_LIBRARIES: LinkedLibraries = { components: [], tokens: [] };

type Store = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => LinkedLibraries;
  set: (next: LinkedLibraries) => void;
};

const stores = new WeakMap<ProjectDocAccessor, Store>();

const NO_STORE: Store = {
  subscribe: () => () => undefined,
  getSnapshot: () => NO_LINKED_LIBRARIES,
  set: () => undefined,
};

/** The linked libraries of the project held by `project` (one store per project document). */
export function linkedLibrariesStore(project: ProjectDocAccessor): Store {
  let store = stores.get(project);
  if (store) return store;
  let value = NO_LINKED_LIBRARIES;
  const listeners = new Set<() => void>();
  store = {
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    getSnapshot: () => value,
    set: (next) => {
      value = next;
      for (const listener of [...listeners]) listener();
    },
  };
  stores.set(project, store);
  return store;
}

/** The linked libraries of `project`, re-rendering when they change (none without a project). */
export function useLinkedLibraries(project: ProjectDocAccessor | null): LinkedLibraries {
  const store = project ? linkedLibrariesStore(project) : NO_STORE;
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
