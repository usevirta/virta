import type { DocConnection } from "./provider";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

/**
 * How long an unused subdocument stays open. Scrolling a frame out of view and back, or closing
 * and reopening the code editor, reuses the synced document instead of syncing it again.
 */
export const SUBDOC_GRACE_MS = 10_000;

/**
 * Opens one subdocument connection; the pool calls it once per open document, and again only to
 * reopen a document whose local edits the server rejected.
 */
export type OpenSubdoc = (docId: string) => DocConnection;

/** One consumer's claim on a subdocument. Hold it while the document is needed. */
export type SubdocHandle = {
  readonly docId: string;
  /**
   * The current document. It is replaced when the pool reopens the subdocument after the server
   * rejected local edits; consumers re-read it whenever the connection notifies them.
   */
  readonly doc: Y.Doc;
  /** Presence on the current document; replaced together with `doc`. Null without presence. */
  readonly awareness: Awareness | null;
  /** Sync status of the shared connection (observable store pair). */
  readonly connection: Pick<DocConnection, "getSnapshot" | "subscribe">;
  /** Gives the claim back; calling it again does nothing. */
  release: () => void;
};

export type SubdocPool = {
  /** Claims a subdocument, opening it if no other consumer holds it. */
  acquire: (docId: string) => SubdocHandle;
  /** Ids of the subdocuments currently open, including those waiting out the grace period. */
  openDocIds: () => string[];
  /**
   * Called with the document id whenever local edits were discarded: the server rejected them
   * (write access lost) and the subdocument was reopened from the server state.
   */
  onDiscard: (listener: (docId: string) => void) => () => void;
  /** Closes every subdocument now; the pool cannot be used afterwards. */
  destroy: () => void;
};

type Entry = {
  connection: DocConnection;
  refs: number;
  closeTimer: ReturnType<typeof setTimeout> | null;
  /** Consumers watching the entry's status; they survive a reopen. */
  listeners: Set<() => void>;
  unsubscribe: () => void;
};

/**
 * Reference-counted subdocument connections (02 §5: page and component sources load on demand).
 * Every consumer of the same document shares one connection; the last release starts the grace
 * period, after which the connection is closed unless someone acquired it again.
 *
 * When the server rejects an update (the connection lost write access, e.g. the page lock moved
 * while local edits were in flight) the local document has diverged for good: the pool drops it,
 * opens the subdocument again from the server state and tells `onDiscard` listeners. Keeping the
 * discarded edits as a local branch is the offline-conflict flow (10 · Multiplayer, M8).
 */
export function createSubdocPool(open: OpenSubdoc, options: { graceMs?: number } = {}): SubdocPool {
  const graceMs = options.graceMs ?? SUBDOC_GRACE_MS;
  const entries = new Map<string, Entry>();
  const discardListeners = new Set<(docId: string) => void>();
  let destroyed = false;

  const close = (docId: string, entry: Entry) => {
    if (entry.closeTimer !== null) clearTimeout(entry.closeTimer);
    entries.delete(docId);
    entry.unsubscribe();
    entry.listeners.clear();
    entry.connection.destroy();
  };

  const notify = (entry: Entry) => {
    for (const listener of [...entry.listeners]) listener();
  };

  const attach = (docId: string, entry: Entry) => {
    const connection = entry.connection;
    entry.unsubscribe = connection.subscribe(() => {
      if (entries.get(docId) !== entry || entry.connection !== connection) return;
      if (connection.getSnapshot().rejected) {
        reopen(docId, entry);
        return;
      }
      if (!entry.refs && entry.closeTimer === null && !connection.getSnapshot().pendingLocal) {
        close(docId, entry);
        return;
      }
      notify(entry);
    });
  };

  const reopen = (docId: string, entry: Entry) => {
    const previous = entry.connection;
    entry.unsubscribe();
    entry.connection = open(docId);
    attach(docId, entry);
    previous.destroy();
    for (const listener of [...discardListeners]) listener(docId);
    notify(entry);
  };

  return {
    acquire: (docId) => {
      if (destroyed) throw new Error("The subdocument pool is closed");
      let entry = entries.get(docId);
      if (entry === undefined) {
        entry = {
          connection: open(docId),
          refs: 0,
          closeTimer: null,
          listeners: new Set(),
          unsubscribe: () => undefined,
        };
        entries.set(docId, entry);
        attach(docId, entry);
      }
      if (entry.closeTimer !== null) {
        clearTimeout(entry.closeTimer);
        entry.closeTimer = null;
      }
      entry.refs += 1;

      const claimed = entry;
      let released = false;
      return {
        docId,
        get doc() {
          return claimed.connection.doc;
        },
        get awareness() {
          return claimed.connection.awareness ?? null;
        },
        connection: {
          getSnapshot: () => claimed.connection.getSnapshot(),
          subscribe: (listener) => {
            claimed.listeners.add(listener);
            return () => {
              claimed.listeners.delete(listener);
            };
          },
        },
        release: () => {
          if (released) return;
          released = true;
          // The pool was destroyed, or the entry already closed: nothing left to give back.
          if (entries.get(docId) !== claimed) return;
          claimed.refs -= 1;
          if (claimed.refs > 0) return;
          claimed.closeTimer = setTimeout(() => {
            claimed.closeTimer = null;
            if (!claimed.connection.getSnapshot().pendingLocal) close(docId, claimed);
          }, graceMs);
        },
      };
    },
    openDocIds: () => [...entries.keys()],
    onDiscard: (listener) => {
      discardListeners.add(listener);
      return () => {
        discardListeners.delete(listener);
      };
    },
    destroy: () => {
      destroyed = true;
      discardListeners.clear();
      for (const [docId, entry] of [...entries]) close(docId, entry);
    },
  };
}
