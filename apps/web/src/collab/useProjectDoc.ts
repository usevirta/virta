import { projectDoc, type ProjectDocAccessor } from "@virta/schema";
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import {
  connectCollab,
  INITIAL_SNAPSHOT,
  type CollabSnapshot,
  type ConnectCollab,
} from "./provider";

/** Lets tests and tools swap the connection factory. The value must be referentially stable. */
export const CollabContext = createContext<{ connect: ConnectCollab }>({ connect: connectCollab });

export type ProjectDocState = CollabSnapshot & {
  /** Typed accessors over the synced document; null until the connection exists. */
  project: ProjectDocAccessor | null;
};

const IDLE: ProjectDocState = { ...INITIAL_SNAPSHOT, project: null };

type ProjectDocStore = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => ProjectDocState;
};

/**
 * A store whose connection lives exactly as long as it has a subscriber: opened on subscribe,
 * destroyed on unsubscribe. Nothing connects during render, and a remount (StrictMode, fast
 * navigation) closes the previous socket before opening the next.
 */
function createProjectDocStore(connect: ConnectCollab, rootDocId: string): ProjectDocStore {
  let live: { connection: ReturnType<ConnectCollab>; project: ProjectDocAccessor } | null = null;
  let state = IDLE;
  let source: CollabSnapshot | null = null;

  return {
    subscribe: (onChange) => {
      const connection = connect(rootDocId);
      live = { connection, project: projectDoc(connection.doc) };
      const unsubscribe = connection.subscribe(onChange);
      onChange();
      return () => {
        unsubscribe();
        live = null;
        state = IDLE;
        source = null;
        connection.destroy();
      };
    },
    getSnapshot: () => {
      if (live === null) return IDLE;
      const snapshot = live.connection.getSnapshot();
      if (state.project !== live.project || source !== snapshot) {
        state = { ...snapshot, project: live.project };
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
  const { connect } = useContext(CollabContext);
  const store = useMemo(() => {
    // A new attempt means a new store, and with it a new connection.
    void attempt;
    return createProjectDocStore(connect, rootDocId);
  }, [connect, rootDocId, attempt]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
