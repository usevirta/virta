import {
  componentSourceDoc,
  pageSourceDoc,
  type ComponentSourceDocAccessor,
  type PageSourceDocAccessor,
} from "@virta/schema";
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { INITIAL_SNAPSHOT, type CollabSnapshot } from "./provider";
import type { SubdocPool } from "./subdoc-pool";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

/** The open project's subdocument pool; provided by the editor route, null outside a project. */
export const SubdocPoolContext = createContext<SubdocPool | null>(null);

/**
 * `docs.id` of the open project's root document, which component source ids derive from
 * (`componentSourceDocId`); provided by the editor route, null outside a project.
 */
export const ProjectDocIdContext = createContext<string | null>(null);

export type PageSourceState = CollabSnapshot & {
  /**
   * Typed `Y.Text` accessors (html, css, js, managedCss) over the page source document; null
   * while nothing is acquired. The texts are empty until the first sync (`openable` turns true).
   */
  source: PageSourceDocAccessor | null;
  /** Presence on the source document (the code editor's cursors); null while nothing is acquired. */
  awareness: Awareness | null;
};

/** A source subdocument's connection state with typed accessors (`A`) over its texts. */
type SourceState<A> = CollabSnapshot & { source: A | null; awareness: Awareness | null };

/** The sources of a component master (template, css, js), like `PageSourceState` for a page. */
export type ComponentSourceState = SourceState<ComponentSourceDocAccessor>;

const IDLE: SourceState<never> = { ...INITIAL_SNAPSHOT, source: null, awareness: null };

type SourceStore<A> = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => SourceState<A>;
};

/** Holds a pool claim exactly while subscribed, like the project document store. */
function createSourceStore<A>(
  pool: SubdocPool,
  docId: string,
  accessorOf: (doc: Y.Doc) => A,
): SourceStore<A> {
  let live: {
    handle: ReturnType<SubdocPool["acquire"]>;
    doc: Y.Doc;
    source: A;
  } | null = null;
  let state: SourceState<A> = IDLE;
  let seen: CollabSnapshot | null = null;

  return {
    subscribe: (onChange) => {
      const handle = pool.acquire(docId);
      live = { handle, doc: handle.doc, source: accessorOf(handle.doc) };
      const unsubscribe = handle.connection.subscribe(onChange);
      onChange();
      return () => {
        unsubscribe();
        live = null;
        state = IDLE;
        seen = null;
        handle.release();
      };
    },
    getSnapshot: () => {
      if (live === null) return IDLE;
      // The pool reopens a document whose local edits the server rejected: follow the new one.
      if (live.doc !== live.handle.doc) {
        live.doc = live.handle.doc;
        live.source = accessorOf(live.doc);
      }
      const snapshot = live.handle.connection.getSnapshot();
      if (state.source !== live.source || seen !== snapshot) {
        state = { ...snapshot, source: live.source, awareness: live.handle.awareness };
        seen = snapshot;
      }
      return state;
    },
  };
}

const NO_SUBSCRIPTION = () => () => undefined;
const IDLE_SNAPSHOT = () => IDLE;

function useSource<A>(sourceDocId: string | null, accessorOf: (doc: Y.Doc) => A): SourceState<A> {
  const pool = useContext(SubdocPoolContext);
  const store = useMemo(
    () =>
      pool === null || sourceDocId === null
        ? null
        : createSourceStore(pool, sourceDocId, accessorOf),
    [pool, sourceDocId, accessorOf],
  );
  return useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? IDLE_SNAPSHOT,
    store?.getSnapshot ?? IDLE_SNAPSHOT,
  );
}

/**
 * Opens a page's source subdocument while the component is mounted (a visible live frame, an
 * open code editor). Consumers of the same page share one connection through the pool; it closes
 * a grace period after the last one unmounts. A null `sourceDocId` opens nothing.
 */
export function usePageSource(sourceDocId: string | null): PageSourceState {
  return useSource(sourceDocId, pageSourceDoc);
}

/**
 * Opens a component master's source subdocument (template, css, js) while mounted, through the
 * pool like `usePageSource`: the component editor and the frames using the master share it.
 */
export function useComponentSource(sourceDocId: string | null): ComponentSourceState {
  return useSource(sourceDocId, componentSourceDoc);
}
