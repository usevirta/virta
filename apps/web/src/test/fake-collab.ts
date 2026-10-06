import {
  addBoard,
  BoardId,
  canOpen,
  CURRENT_SCHEMA_VERSION,
  createProjectDoc,
  newId,
  projectDoc,
} from "@virta/schema";
import { INITIAL_SNAPSHOT, type CollabConnection, type CollabSnapshot } from "../collab/provider";
import type * as Y from "yjs";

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
};

/** An in-memory stand-in for the collab connection, driven by the test. */
export function fakeCollab(
  doc: Y.Doc,
  initial: Partial<Omit<CollabSnapshot, "openable">> = {},
): FakeCollab {
  const listeners = new Set<() => void>();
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
      return {
        doc,
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        destroy: () => {
          destroyed += 1;
        },
      };
    },
    set: (next) => {
      patch = { ...patch, ...next };
      update();
    },
    opened: () => opened,
    destroyed: () => destroyed,
  };
}
