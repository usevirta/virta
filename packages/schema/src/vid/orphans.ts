import type { ProjectDocAccessor } from "../ydoc";

/*
 * Orphaned references (04 · vid): document entries that point at an element by vid, found again
 * after an edit lost some vids of a page. Each kind of reference (flows, snapshot actions, comment
 * anchors) comes from its own provider; a registry asks all of them.
 */

/** One entry that points at a vid the page no longer has. */
export type OrphanedRef = {
  /** What holds the reference, such as "flow". */
  kind: string;
  /** Id of the referencing entry. */
  id: string;
  /** The lost vid it points at. */
  vid: string;
  /** The board the entry lives in, for references kept in a board. */
  boardId?: string;
  /** The action of the entry holding the reference, for snapshot actions. */
  actionIndex?: number;
};

export type OrphanQuery = {
  project: ProjectDocAccessor;
  /** The page whose vids were lost. */
  pageId: string;
  lostVids: ReadonlySet<string>;
};

export type OrphanRefProvider = {
  kind: string;
  /** Reads the references; synchronous, so providers backed by a server read their own cache. */
  find: (query: OrphanQuery) => OrphanedRef[];
  /**
   * Calls `onChange` whenever what `find` reads may have changed (document or cache); returns the
   * function that stops it.
   */
  subscribe?: (project: ProjectDocAccessor, onChange: () => void) => () => void;
};

export type OrphanRegistry = {
  /** Adds a provider; returns the function that removes it. */
  register: (provider: OrphanRefProvider) => () => void;
  /** References to `lostVids` of the page, from every registered provider. */
  find: (query: OrphanQuery) => OrphanedRef[];
  /**
   * Calls `onChange` when any provider's references may have changed, or a provider was added or
   * removed; returns the function that stops it.
   */
  subscribe: (project: ProjectDocAccessor, onChange: () => void) => () => void;
};

export function createOrphanRegistry(): OrphanRegistry {
  const providers = new Set<OrphanRefProvider>();
  const watchers = new Set<() => void>();
  const changed = () => {
    for (const watcher of [...watchers]) watcher();
  };
  return {
    register(provider) {
      providers.add(provider);
      changed();
      return () => {
        if (providers.delete(provider)) changed();
      };
    },
    subscribe(project, onChange) {
      const active = new Map<OrphanRefProvider, () => void>();
      const sync = () => {
        for (const [provider, stop] of active) {
          if (providers.has(provider)) continue;
          stop();
          active.delete(provider);
        }
        for (const provider of providers) {
          if (!active.has(provider) && provider.subscribe)
            active.set(provider, provider.subscribe(project, onChange));
        }
      };
      const watcher = () => {
        sync();
        onChange();
      };
      sync();
      watchers.add(watcher);
      return () => {
        watchers.delete(watcher);
        for (const stop of active.values()) stop();
        active.clear();
      };
    },
    find(query) {
      if (query.lostVids.size === 0) return [];
      return [...providers].flatMap((provider) => provider.find(query));
    },
  };
}

/** Where `findOrphanedRefs` looks: the project document and the providers registered for it. */
export type OrphanSources = {
  project: ProjectDocAccessor;
  registry: OrphanRegistry;
};

const compareRefs = (a: OrphanedRef, b: OrphanedRef) =>
  a.kind.localeCompare(b.kind) ||
  (a.boardId ?? "").localeCompare(b.boardId ?? "") ||
  a.id.localeCompare(b.id) ||
  (a.actionIndex ?? -1) - (b.actionIndex ?? -1) ||
  a.vid.localeCompare(b.vid);

/** Identifies one orphaned reference (kind, board, entry, action and vid). */
export const orphanRefKey = (ref: OrphanedRef): string =>
  [ref.kind, ref.boardId ?? "", ref.id, ref.actionIndex ?? "", ref.vid].join("\u0000");

/**
 * The references that point at `lostVids` of a page (04 · vid), from every provider of the
 * registry, without duplicates and in a stable order (kind, board, id, action, vid). Read-only:
 * it reads the current document, so peers that merged the same edits get the same list.
 */
export function findOrphanedRefs(
  pageId: string,
  lostVids: ReadonlySet<string>,
  sources: OrphanSources,
): OrphanedRef[] {
  const seen = new Set<string>();
  const refs: OrphanedRef[] = [];
  for (const ref of sources.registry.find({ project: sources.project, pageId, lostVids })) {
    const key = orphanRefKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(ref);
  }
  return refs.sort(compareRefs);
}
