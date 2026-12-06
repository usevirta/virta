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
  find: (query: OrphanQuery) => OrphanedRef[];
};

export type OrphanRegistry = {
  /** Adds a provider; returns the function that removes it. */
  register: (provider: OrphanRefProvider) => () => void;
  /** References to `lostVids` of the page, from every registered provider. */
  find: (query: OrphanQuery) => OrphanedRef[];
};

export function createOrphanRegistry(): OrphanRegistry {
  const providers = new Set<OrphanRefProvider>();
  return {
    register(provider) {
      providers.add(provider);
      return () => {
        providers.delete(provider);
      };
    },
    find(query) {
      if (query.lostVids.size === 0) return [];
      return [...providers].flatMap((provider) => provider.find(query));
    },
  };
}
