import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider";
import { canOpen, documentName } from "@virta/schema";
import { parseCollabProjectEvent, type ProjectEvent } from "@virta/schema/project-events";
import * as Y from "yjs";
import { draftStore, offlineStore, type DraftStore, type OfflineStore } from "./offline";
import { sourceReplica } from "./source-replica";
import { MAX_SYNC_FRAME_BYTES, splitSyncMessage } from "./sync-frames";
import { isRejectedUpdate, parseAccessMessage, parsePersistenceMessage } from "./sync-status";
import type { PageLocks } from "../locks/page-locks";
import type { Awareness } from "y-protocols/awareness";

/**
 * What the save chip shows: first handshake, everything stored in the database, local edits not
 * stored yet, no socket (or a server that cannot store edits now: they stay on this device).
 */
export type ConnectionStatus = "connecting" | "synced" | "syncing" | "offline";

/** Why the server could not open a document, from the reason codes of the collab server. */
export type CollabFailure = "unsupported" | "failed";

export type CollabSnapshot = {
  status: ConnectionStatus;
  storageFailed?: boolean;
  pendingLocal?: boolean;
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
   * document has diverged and must be reopened from the server; the update never clears. Updates
   * refused while the server cannot store edits do not count: they are sent again later.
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
  drafts?: DraftStore;
  pending?: Promise<string[]>;
  openSubdoc: (docId: string) => DocConnection;
  /**
   * Project events relayed by the collab server on the root document; absent on connections
   * without them (tests).
   */
  onProjectEvent?: (listener: (event: ProjectClientEvent) => void) => () => void;
};

/**
 * A project event (`@virta/schema/project-events`). Besides the server's `resync`, the provider
 * emits one itself after the root document authenticated again: events sent while it was
 * disconnected are lost, so whatever they could have changed must be read again.
 */
export type ProjectClientEvent = ProjectEvent;

export type ConnectCollab = (
  rootDocId: string,
  userId?: string,
  locks?: PageLocks,
) => CollabConnection;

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

/**
 * Reduces the provider's low-level state to one status. A closed socket always means offline, and
 * so does a server refusing edits (its write buffer is full). "synced" needs every local edit
 * applied by the server and stored in the database (`saved`, from the server's persistence
 * message), not just applied.
 */
export function connectionStatus(input: {
  socket: WebSocketStatus;
  synced: boolean;
  unsyncedChanges: number;
  saved: boolean;
  accepting: boolean;
}): ConnectionStatus {
  if (input.socket === WebSocketStatus.Disconnected) return "offline";
  if (input.socket === WebSocketStatus.Connecting || !input.synced) return "connecting";
  if (!input.accepting) return "offline";
  return input.unsyncedChanges > 0 || !input.saved ? "syncing" : "synced";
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
 * The shared socket, sending a document update larger than a frame (a long offline session's
 * edits, sent again when the server asks) in several frames: one frame would exceed the server's
 * message limit, which closes the socket, and every reconnection would send it again.
 */
class FramedSocket extends HocuspocusProviderWebsocket {
  /** Told the address of each message split, and into how many frames, before they are sent. */
  readonly onSplit = new Set<(address: string, frames: number) => void>();

  override send(message: unknown): void {
    // Reconnect exchanges state vectors. Never queue stale update frames behind a new handshake.
    if (this.status !== WebSocketStatus.Connected) return;
    const split =
      message instanceof Uint8Array ? splitSyncMessage(message, MAX_SYNC_FRAME_BYTES) : null;
    if (split === null) {
      super.send(message);
      return;
    }
    for (const listener of this.onSplit) listener(split.address, split.frames.length);
    for (const frame of split.frames) super.send(frame);
  }
}

function openDocument(
  socket: FramedSocket,
  docId: string,
  checkOpenable: ((doc: Y.Doc) => boolean) | null,
  token: string,
  onEvent?: (event: ProjectClientEvent) => void,
  cache?: OfflineStore,
) {
  const doc = new Y.Doc();
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    token,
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
  // Durability as last told by the server; unknown, so not saved, until it tells.
  let saved = false;
  let accepting = true;
  let snapshot = INITIAL_SNAPSHOT;
  let authenticated = false;
  let closed = false;
  let cachedAccess: boolean | undefined;
  let disconnected = false;
  const storeUpdate = (update: Uint8Array) => {
    if (!cache || !everSynced) return;
    cache.save(docId, { update, readOnly: snapshot.readOnly });
  };

  function refresh(): void {
    const synced =
      provider.synced && provider.isAuthenticated && socket.status === WebSocketStatus.Connected;
    const initial = synced && !everSynced;
    if (synced) {
      everSynced = true;
      cachedAccess = undefined;
      disconnected = false;
    } else if (socket.status === WebSocketStatus.Disconnected) disconnected = true;
    const next: CollabSnapshot = {
      status: connectionStatus({
        socket: disconnected && everSynced ? WebSocketStatus.Disconnected : socket.status,
        synced,
        unsyncedChanges: provider.unsyncedChanges,
        saved,
        accepting,
      }),
      denied,
      failure,
      readOnly: cachedAccess ?? access ?? provider.authorizedScope === "readonly",
      rejected,
      openable: everSynced ? (checkOpenable?.(doc) ?? true) : null,
    };
    if (sameSnapshot(snapshot, next)) return;
    const changedAccess = snapshot.readOnly !== next.readOnly;
    snapshot = next;
    if (cache && synced && (initial || changedAccess))
      cache.save(docId, { update: Y.encodeStateAsUpdate(doc), readOnly: next.readOnly });
    for (const listener of [...listeners]) listener();
  }

  provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
    failure = failureOf(reason);
    denied = failure === null;
  });
  provider.on("authenticated", () => {
    if (authenticated) onEvent?.({ type: "resync" });
    authenticated = true;
    denied = false;
    failure = null;
    // A (re)authentication announces the current scope; earlier access messages are outdated.
    access = null;
    // The new connection reports its own durability. `accepting` stays as last told: the server
    // tells it before refusing anything, possibly before this event.
    saved = false;
  });
  provider.on("stateless", ({ payload }: { payload: string }) => {
    if (onEvent) {
      const event = parseCollabProjectEvent(payload);
      if (event !== null) {
        onEvent(event);
        return;
      }
    }
    const persistence = parsePersistenceMessage(payload);
    if (persistence !== null) {
      const resumed = !accepting && persistence.accepting;
      saved = persistence.saved;
      accepting = persistence.accepting;
      // The server refused edits while it could not store them: send what it lacks again.
      if (resumed) provider.forceSync();
      refresh();
      return;
    }
    const message = parseAccessMessage(payload);
    if (message === null) return;
    access = message.readOnly;
    refresh();
  });
  provider.on("message", ({ event }: { event: MessageEvent }) => {
    if (rejected || !accepting || !isRejectedUpdate(event.data)) return;
    rejected = true;
    refresh();
  });
  // The server confirms each frame of a split message: wait for all of them.
  const onSplit = (address: string, frames: number) => {
    if (address !== provider.effectiveName) return;
    for (let frame = 1; frame < frames; frame += 1) provider.incrementUnsyncedChanges();
  };
  socket.onSplit.add(onSplit);
  for (const event of PROVIDER_EVENTS) provider.on(event, refresh);
  meta?.observe(refresh);
  // A provider on a shared socket is not attached automatically.
  if (cache) {
    doc.on("update", storeUpdate);
    void cache.load(docId).then((saved) => {
      if (closed) return;
      if (saved) {
        Y.applyUpdate(doc, saved.update, provider);
        everSynced = true;
        cachedAccess = saved.readOnly;
        disconnected = true;
      }
      provider.attach();
      refresh();
    });
  } else {
    provider.attach();
    refresh();
  }

  return {
    doc,
    awareness: provider.awareness ?? undefined,
    getSnapshot: () => snapshot,
    sendUpdate: (update: Uint8Array) => provider.documentUpdateHandler(update, null),
    resetRejection: () => {
      rejected = false;
      provider.decrementUnsyncedChanges();
      refresh();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy: () => {
      closed = true;
      doc.off("update", storeUpdate);
      socket.onSplit.delete(onSplit);
      meta?.unobserve(refresh);
      listeners.clear();
      // Detaches from the socket (telling the server to close the document) but keeps it open.
      provider.destroy();
      doc.destroy();
    },
  };
}

/**
 * Opens the project document over the collab WebSocket. Restore the local replica before
 * the first sync: migrations run on the server only, the client just checks `canOpen`.
 * Subdocuments share the socket (Hocuspocus multiplexes documents per connection), so a project
 * with many open frames still uses one WebSocket. `WebSocketPolyfill` replaces the browser's
 * WebSocket (tests).
 */
export function createCollabConnection(
  url: string,
  rootDocId: string,
  options: {
    userId?: string;
    token?: string;
    locks?: PageLocks;
    WebSocketPolyfill?: typeof WebSocket;
  } = {},
): CollabConnection {
  // A scoped share must never load or save the account's offline replica.
  const userId = options.token === undefined ? options.userId : undefined;
  const token = options.token ?? (userId ? "user:" + userId : "");
  const socket = new FramedSocket({
    url,
    WebSocketPolyfill: options.WebSocketPolyfill ?? globalThis.WebSocket,
    delay: 1000,
    factor: 2,
    maxDelay: 30000,
    jitter: true,
    maxAttempts: 0,
  });
  const listeners = new Set<() => void>();
  let failed = false;
  const cache = userId
    ? offlineStore(userId, rootDocId, () => {
        if (!failed) {
          failed = true;
          refresh();
        }
      })
    : undefined;
  const drafts = draftStore(cache);
  const eventListeners = new Set<(event: ProjectClientEvent) => void>();
  const root = openDocument(
    socket,
    rootDocId,
    canOpen,
    token,
    (event) => {
      for (const listener of [...eventListeners]) listener(event);
    },
    cache,
  );
  const subdocs = new Set<DocConnection>();
  let snapshot = root.getSnapshot();
  function refresh() {
    const next = root.getSnapshot();
    let status = next.status;
    for (const source of subdocs) {
      const child = source.getSnapshot();
      if (child.status === "offline") status = "offline";
      if (child.status === "syncing" && status === "synced") status = "syncing";
    }
    if (sameSnapshot(snapshot, { ...next, status }) && !!snapshot.storageFailed === failed) return;
    snapshot = { ...next, status, storageFailed: failed };
    for (const listener of listeners) listener();
  }
  root.subscribe(refresh);
  let destroyed = false;

  return {
    doc: root.doc,
    awareness: root.awareness,
    drafts,
    pending: cache?.pending(),
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onProjectEvent: (listener) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    openSubdoc: (docId) => {
      if (destroyed) throw new Error("The collab connection is closed");
      const connection = sourceReplica(
        docId,
        openDocument(socket, docId, null, token),
        drafts,
        cache,
        options.locks,
      );
      connection.subscribe(refresh);
      subdocs.add(connection);
      return {
        ...connection,
        get doc() {
          return connection.doc;
        },
        destroy: () => {
          if (!subdocs.delete(connection)) return;
          connection.destroy();
          refresh();
        },
      };
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      listeners.clear();
      eventListeners.clear();
      for (const connection of subdocs) connection.destroy();
      subdocs.clear();
      root.destroy();
      socket.destroy();
    },
  };
}

/** Connection factory used by the app; the URL is resolved when a project is opened. */
export const connectCollab: ConnectCollab = (rootDocId, userId, locks) =>
  createCollabConnection(resolveCollabUrl(import.meta.env, window.location), rootDocId, {
    userId,
    locks,
  });
