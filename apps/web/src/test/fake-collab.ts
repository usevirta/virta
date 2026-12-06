import {
  addBoard,
  BoardId,
  canOpen,
  CURRENT_SCHEMA_VERSION,
  createProjectDoc,
  newId,
  projectDoc,
} from "@virta/schema";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import {
  INITIAL_SNAPSHOT,
  type CollabConnection,
  type CollabSnapshot,
  type DocConnection,
} from "../collab/provider";

export const FIRST_BOARD_NAME = "Board 1";

/** A project document as the server hands it out: one board, at the given schema version. */
export function projectFixture(schemaVersion = CURRENT_SCHEMA_VERSION): Y.Doc {
  const doc = createProjectDoc(
    {
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
      libraryPrefix: "app",
    },
    "system",
  );
  addBoard(
    projectDoc(doc),
    {
      id: BoardId.parse(newId()),
      name: FIRST_BOARD_NAME,
      order: 0,
      nodes: {},
      zOrder: [],
      flows: {},
      startingPoints: {},
    },
    "system",
  );
  if (schemaVersion !== CURRENT_SCHEMA_VERSION) {
    doc.getMap("meta").set("schemaVersion", schemaVersion);
  }
  return doc;
}

export type FakeCollab = {
  connect: () => CollabConnection;
  doc: Y.Doc;
  /** Changes what the connection reports; `openable` follows the document once synced. */
  set: (patch: Partial<Omit<CollabSnapshot, "openable">>) => void;
  /** How many connections were opened and how many of them were destroyed. */
  opened: () => number;
  destroyed: () => number;
  /** Subdocuments opened over the connection, in order, and the ones still open. */
  subdocsOpened: () => string[];
  subdocsOpen: () => string[];
  /** The document behind an open subdocument, to play the server's side of the sync. */
  subdoc: (docId: string) => Y.Doc | undefined;
  /** The presence on the project document of the latest connection, to play other actors. */
  awareness: () => Awareness | undefined;
  /** The presence of an open subdocument, to play other clients' cursors. */
  subdocAwareness: (docId: string) => Awareness | undefined;
  /** Changes what an open subdocument connection reports (offline, denied, read-only). */
  setSubdoc: (docId: string, patch: Partial<Omit<CollabSnapshot, "openable">>) => void;
};

/** An in-memory stand-in for the collab connection, driven by the test. */
export function fakeCollab(
  doc: Y.Doc,
  initial: Partial<Omit<CollabSnapshot, "openable">> = {},
): FakeCollab {
  const listeners = new Set<() => void>();
  const subdocsOpened: string[] = [];
  const subdocs = new Map<string, Y.Doc>();
  const awareness = new Map<string, Awareness>();
  const subdocStates = new Map<string, { snapshot: CollabSnapshot; listeners: Set<() => void> }>();
  let rootAwareness: Awareness | undefined;
  let opened = 0;
  let destroyed = 0;
  let patch = initial;
  const read = (): CollabSnapshot => {
    const status = patch.status ?? INITIAL_SNAPSHOT.status;
    return {
      ...INITIAL_SNAPSHOT,
      ...patch,
      status,
      openable: status === "connecting" ? null : canOpen(doc),
    };
  };
  let snapshot = read();
  const update = () => {
    snapshot = read();
    for (const listener of [...listeners]) listener();
  };
  return {
    doc,
    connect: () => {
      opened += 1;
      rootAwareness = new Awareness(doc);
      const presence = rootAwareness;
      return {
        doc,
        awareness: presence,
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        destroy: () => {
          destroyed += 1;
          presence.destroy();
        },
        openSubdoc: (docId): DocConnection => {
          subdocsOpened.push(docId);
          const subdoc = new Y.Doc();
          subdocs.set(docId, subdoc);
          const presence = new Awareness(subdoc);
          awareness.set(docId, presence);
          const state = {
            snapshot: { ...INITIAL_SNAPSHOT, status: "synced", openable: true } as CollabSnapshot,
            listeners: new Set<() => void>(),
          };
          subdocStates.set(docId, state);
          return {
            doc: subdoc,
            awareness: presence,
            getSnapshot: () => state.snapshot,
            subscribe: (listener) => {
              state.listeners.add(listener);
              return () => {
                state.listeners.delete(listener);
              };
            },
            destroy: () => {
              presence.destroy();
              awareness.delete(docId);
              subdocs.delete(docId);
              subdocStates.delete(docId);
            },
          };
        },
      };
    },
    set: (next) => {
      patch = { ...patch, ...next };
      update();
    },
    opened: () => opened,
    destroyed: () => destroyed,
    subdocsOpened: () => [...subdocsOpened],
    subdocsOpen: () => [...subdocs.keys()],
    awareness: () => rootAwareness,
    subdoc: (docId) => subdocs.get(docId),
    subdocAwareness: (docId) => awareness.get(docId),
    setSubdoc: (docId, next) => {
      const state = subdocStates.get(docId);
      if (!state) throw new Error(`Subdocument ${docId} is not open`);
      state.snapshot = { ...state.snapshot, ...next };
      for (const listener of [...state.listeners]) listener();
    },
  };
}
