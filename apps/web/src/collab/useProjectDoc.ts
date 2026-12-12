import { projectDoc, type ProjectDocAccessor } from "@virta/schema";
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import {
  connectCollab,
  INITIAL_SNAPSHOT,
  type CollabConnection,
  type CollabSnapshot,
  type ConnectCollab,
} from "./provider";
import { createSubdocPool, type SubdocPool } from "./subdoc-pool";
import type { Awareness } from "y-protocols/awareness";

/**
 * Lets tests and tools swap the connection factory and the subdocument grace period. The value
 * must be referentially stable.
 */
export const CollabContext = createContext<{ connect: ConnectCollab; subdocGraceMs?: number }>({
  connect: connectCollab,
});

export type ProjectDocState = CollabSnapshot & {
  /** Typed accessors over the synced document; null until the connection exists. */
  project: ProjectDocAccessor | null;
  /** Page and component sources of this project, opened on demand; null without a connection. */
  subdocs: SubdocPool | null;
  /** Presence of the project's actors (collab/presence); null without a connection. */
  awareness: Awareness | null;
  /** Project events relayed on the root document; null without a connection or without events. */
  events: NonNullable<CollabConnection["onProjectEvent"]> | null;
};

const IDLE: ProjectDocState = {
  ...INITIAL_SNAPSHOT,
  project: null,
  subdocs: null,
  awareness: null,
  events: null,
};

type ProjectDocStore = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => ProjectDocState;
};

/**
 * A store whose connection lives exactly as long as it has a subscriber: opened on subscribe,
 * destroyed on unsubscribe. Nothing connects during render, and a remount (StrictMode, fast
 * navigation) closes the previous socket before opening the next. The subdocument pool shares
 * the connection's lifetime: leaving the project closes every page source with it.
 */
function createProjectDocStore(
  connect: ConnectCollab,
  rootDocId: string,
  subdocGraceMs: number | undefined,
): ProjectDocStore {
  let live: {
    connection: ReturnType<ConnectCollab>;
    project: ProjectDocAccessor;
    subdocs: SubdocPool;
  } | null = null;
  let state = IDLE;
  let source: CollabSnapshot | null = null;

  return {
    subscribe: (onChange) => {
      const connection = connect(rootDocId);
      const subdocs = createSubdocPool(connection.openSubdoc, { graceMs: subdocGraceMs });
      live = { connection, project: projectDoc(connection.doc), subdocs };
      const unsubscribe = connection.subscribe(onChange);
      onChange();
      return () => {
        unsubscribe();
        live = null;
        state = IDLE;
        source = null;
        subdocs.destroy();
        connection.destroy();
      };
    },
    getSnapshot: () => {
      if (live === null) return IDLE;
      const snapshot = live.connection.getSnapshot();
      if (state.project !== live.project || source !== snapshot) {
        state = {
          ...snapshot,
          project: live.project,
          subdocs: live.subdocs,
          awareness: live.connection.awareness ?? null,
          events: live.connection.onProjectEvent ?? null,
        };
        source = snapshot;
      }
      return state;
    },
  };
}

/**
 * Opens a project's root document while the component is mounted. Changing `attempt` closes the
 * connection and opens a fresh one, which is how a retry works.
 */
export function useProjectDoc(rootDocId: string, attempt = 0): ProjectDocState {
  const { connect, subdocGraceMs } = useContext(CollabContext);
  const store = useMemo(() => {
    // A new attempt means a new store, and with it a new connection.
    void attempt;
    return createProjectDocStore(connect, rootDocId, subdocGraceMs);
  }, [connect, rootDocId, attempt, subdocGraceMs]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
