import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider";
import { canOpen, documentName } from "@virta/schema";
import * as Y from "yjs";
import { isRejectedUpdate, parseAccessMessage } from "./sync-status";
import type { Awareness } from "y-protocols/awareness";

/** What the save chip shows: first handshake, everything stored, local edits in flight, no socket. */
export type ConnectionStatus = "connecting" | "synced" | "syncing" | "offline";

/** Why the server could not open a document, from the reason codes of the collab server. */
export type CollabFailure = "unsupported" | "failed";

export type CollabSnapshot = {
  status: ConnectionStatus;
  /** The server refused the document (signed out or no access). */
  denied: boolean;
  /** The server accepted the connection but could not load the document. */
  failure: CollabFailure | null;
  /**
   * The server accepts no edits from this connection: the scope announced at authentication,
   * replaced by the latest access message (source documents switch when the lock moves).
   */
  readOnly: boolean;
  /**
   * The server refused an update this connection sent (it became read-only meanwhile). The local
   * document has diverged and must be reopened from the server; the update never clears.
   */
  rejected: boolean;
  /** Known after the first sync; false when the document is newer than this build understands. */
  openable: boolean | null;
};

/**
 * A live link to one collab document. Everything except `doc` and `awareness` is observable through
 * the store pair.
 */
export type DocConnection = {
  readonly doc: Y.Doc;
  /**
   * Presence on this document: board presence on the project document, cursors in the code editor
   * on page sources; absent where there is none.
   */
  readonly awareness?: Awareness;
  getSnapshot: () => CollabSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Stops syncing and frees the document; the connection cannot be reused. */
  destroy: () => void;
};

/**
 * The project's root document plus the socket it travels on. Page and component sources are
 * separate documents (02 §5) opened on demand over the same socket, never at project open.
 */
export type CollabConnection = DocConnection & {
  /** Opens a subdocument (a `docs.id`) multiplexed over the root document's socket. */
  openSubdoc: (docId: string) => DocConnection;
};

export type ConnectCollab = (rootDocId: string) => CollabConnection;

export const INITIAL_SNAPSHOT: CollabSnapshot = {
  status: "connecting",
  denied: false,
  failure: null,
  readOnly: false,
  rejected: false,
  openable: null,
};

/**
 * Maps the collab server's refusal reason; anything it does not know is an access refusal. A
 * build that wrote the schema version (only the server may) is outdated: it must reload too.
 */
export function failureOf(reason: string): CollabFailure | null {
  if (reason === "schema_unsupported" || reason === "schema_version_readonly") {
    return "unsupported";
  }
  if (reason === "load_failed") return "failed";
  return null;
}

/** Reduces the provider's low-level state to one status. A closed socket always means offline. */
export function connectionStatus(input: {
  socket: WebSocketStatus;
  synced: boolean;
  unsyncedChanges: number;
}): ConnectionStatus {
  if (input.socket === WebSocketStatus.Disconnected) return "offline";
  if (input.socket === WebSocketStatus.Connecting || !input.synced) return "connecting";
  return input.unsyncedChanges > 0 ? "syncing" : "synced";
}

const DEV_COLLAB_URL = "ws://localhost:3102";
const PROXY_COLLAB_PATH = "/collab";

/**
 * `VITE_COLLAB_URL` when set, the local collab server in development, the proxy mount `/collab`
 * otherwise. A path is resolved against the page origin, because the session cookie is host-bound.
 */
export function resolveCollabUrl(
  env: { VITE_COLLAB_URL?: string; DEV: boolean },
  location: { protocol: string; host: string },
): string {
  const configured = env.VITE_COLLAB_URL?.trim();
  const url = configured ? configured : env.DEV ? DEV_COLLAB_URL : PROXY_COLLAB_PATH;
  if (!url.startsWith("/")) return url;
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${url}`;
}

function sameSnapshot(a: CollabSnapshot, b: CollabSnapshot): boolean {
  return (
    a.status === b.status &&
    a.denied === b.denied &&
    a.failure === b.failure &&
    a.readOnly === b.readOnly &&
    a.rejected === b.rejected &&
    a.openable === b.openable
  );
}

const PROVIDER_EVENTS = [
  "status",
  "synced",
  "unsyncedChanges",
  "authenticated",
  "authenticationFailed",
  "disconnect",
  "close",
] as const;

/**
 * Opens one document on a shared socket. `checkOpenable` judges the synced document (project
 * documents check their schema version); without it a synced document is always openable.
 */
function openDocument(
  socket: HocuspocusProviderWebsocket,
  docId: string,
  checkOpenable: ((doc: Y.Doc) => boolean) | null,
): DocConnection {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: documentName(docId),
    document: doc,
  });
  const meta = checkOpenable === null ? null : doc.getMap("meta");
  const listeners = new Set<() => void>();
  let denied = false;
  let failure: CollabFailure | null = null;
  let everSynced = false;
  // Write access sent by the server after authentication; null until the first access message.
  let access: boolean | null = null;
  let rejected = false;
  let snapshot = INITIAL_SNAPSHOT;

  function refresh(): void {
    if (provider.synced) everSynced = true;
    const next: CollabSnapshot = {
      status: connectionStatus({
        socket: socket.status,
        synced: provider.synced,
        unsyncedChanges: provider.unsyncedChanges,
      }),
      denied,
      failure,
      readOnly: access ?? provider.authorizedScope === "readonly",
      rejected,
      openable: everSynced ? (checkOpenable?.(doc) ?? true) : null,
    };
    if (sameSnapshot(snapshot, next)) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  }

  provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
    failure = failureOf(reason);
    denied = failure === null;
  });
  provider.on("authenticated", () => {
    denied = false;
    failure = null;
    // A (re)authentication announces the current scope; earlier access messages are outdated.
    access = null;
  });
  provider.on("stateless", ({ payload }: { payload: string }) => {
    const message = parseAccessMessage(payload);
    if (message === null) return;
    access = message.readOnly;
    refresh();
  });
  provider.on("message", ({ event }: { event: MessageEvent }) => {
    if (rejected || !isRejectedUpdate(event.data)) return;
    rejected = true;
    refresh();
  });
  for (const event of PROVIDER_EVENTS) provider.on(event, refresh);
  meta?.observe(refresh);
  // A provider on a shared socket is not attached automatically.
  provider.attach();
  refresh();

  return {
    doc,
    awareness: provider.awareness ?? undefined,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy: () => {
      meta?.unobserve(refresh);
      listeners.clear();
      // Detaches from the socket (telling the server to close the document) but keeps it open.
      provider.destroy();
      doc.destroy();
    },
  };
}

/**
 * Opens the project document over the collab WebSocket. The document starts empty and is filled
 * by the first sync: migrations run on the server only, the client just checks `canOpen`.
 * Subdocuments share the socket (Hocuspocus multiplexes documents per connection), so a project
 * with many open frames still uses one WebSocket.
 */
export function createCollabConnection(url: string, rootDocId: string): CollabConnection {
  const socket = new HocuspocusProviderWebsocket({ url });
  const root = openDocument(socket, rootDocId, canOpen);
  const subdocs = new Set<DocConnection>();
  let destroyed = false;

  return {
    doc: root.doc,
    awareness: root.awareness,
    getSnapshot: root.getSnapshot,
    subscribe: root.subscribe,
    openSubdoc: (docId) => {
      if (destroyed) throw new Error("The collab connection is closed");
      const connection = openDocument(socket, docId, null);
      subdocs.add(connection);
      return {
        ...connection,
        destroy: () => {
          if (!subdocs.delete(connection)) return;
          connection.destroy();
        },
      };
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const connection of subdocs) connection.destroy();
      subdocs.clear();
      root.destroy();
      socket.destroy();
    },
  };
}

/** Connection factory used by the app; the URL is resolved when a project is opened. */
export const connectCollab: ConnectCollab = (rootDocId) =>
  createCollabConnection(resolveCollabUrl(import.meta.env, window.location), rootDocId);
