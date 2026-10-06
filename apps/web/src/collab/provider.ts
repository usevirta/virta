import { HocuspocusProvider, WebSocketStatus } from "@hocuspocus/provider";
import { canOpen, documentName } from "@virta/schema";
import * as Y from "yjs";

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
  /** The server accepts no edits from this connection. */
  readOnly: boolean;
  /** Known after the first sync; false when the document is newer than this build understands. */
  openable: boolean | null;
};

/** A live link to one collab document. Everything except `doc` is observable through the store pair. */
export type CollabConnection = {
  readonly doc: Y.Doc;
  getSnapshot: () => CollabSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** Closes the socket and frees the document; the connection cannot be reused. */
  destroy: () => void;
};

export type ConnectCollab = (rootDocId: string) => CollabConnection;

export const INITIAL_SNAPSHOT: CollabSnapshot = {
  status: "connecting",
  denied: false,
  failure: null,
  readOnly: false,
  openable: null,
};

/** Maps the collab server's refusal reason; anything it does not know is an access refusal. */
export function failureOf(reason: string): CollabFailure | null {
  if (reason === "schema_unsupported") return "unsupported";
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
 * Opens the project document over the collab WebSocket. The document starts empty and is filled
 * by the first sync: migrations run on the server only, the client just checks `canOpen`.
 */
export function createCollabConnection(url: string, rootDocId: string): CollabConnection {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({ url, name: documentName(rootDocId), document: doc });
  const meta = doc.getMap("meta");
  const listeners = new Set<() => void>();
  let denied = false;
  let failure: CollabFailure | null = null;
  let everSynced = false;
  let snapshot = INITIAL_SNAPSHOT;

  function refresh(): void {
    if (provider.synced) everSynced = true;
    const next: CollabSnapshot = {
      status: connectionStatus({
        socket: provider.configuration.websocketProvider.status,
        synced: provider.synced,
        unsyncedChanges: provider.unsyncedChanges,
      }),
      denied,
      failure,
      readOnly: provider.authorizedScope === "readonly",
      openable: everSynced ? canOpen(doc) : null,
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
  });
  for (const event of PROVIDER_EVENTS) provider.on(event, refresh);
  meta.observe(refresh);
  refresh();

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
      meta.unobserve(refresh);
      listeners.clear();
      provider.destroy();
      doc.destroy();
    },
  };
}

/** Connection factory used by the app; the URL is resolved when a project is opened. */
export const connectCollab: ConnectCollab = (rootDocId) =>
  createCollabConnection(resolveCollabUrl(import.meta.env, window.location), rootDocId);
