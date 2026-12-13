import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { documentName } from "@virta/schema";
import { agentCollabToken } from "@virta/schema/agent-sessions";
import { ConflictError } from "@virta/schema/errors";
import { CollabAccessMessage } from "@virta/schema/locks";
import {
  createPresencePublisher,
  presenceColor,
  type PresencePublisher,
} from "@virta/schema/presence";
import { WebSocket } from "ws";
import * as Y from "yjs";

export type AgentCollabOptions = {
  /** WebSocket URL of the collab server. */
  url: string;
  /** The MCP server's agent-only collab credential (COLLAB_AGENT_TOKEN). */
  agentToken: string;
  sessionId: string;
  /** Shared by sessions using the same credential on this root. */
  agentId: string;
  /** The session's secret; the collab server checks it against the session row's hash. */
  sessionSecret: string;
  /** Presence label, `<client name> · <user name>`. */
  label: string;
  /** The project's root document, whose awareness carries presence. */
  rootDocId: string;
  /** How long opening a document may take before failing. */
  syncTimeoutMs?: number;
  /**
   * Called once when the connection is lost: refused access, no server, or the first disconnect
   * after it was established (the session ends rather than reconnect with stale state).
   */
  onLost?: (reason: string) => void;
};

export class CollabUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CollabUnavailableError";
  }
}

/**
 * The collab server refused a write (the connection is read-only: lock not held or lost, or the
 * role no longer allows it). The local copy was discarded; the next read or write syncs afresh.
 */
export class WriteRefusedError extends Error {
  constructor(readonly docId: string) {
    super("The collab server refused the write");
    this.name = "WriteRefusedError";
  }
}

const DEFAULT_SYNC_TIMEOUT_MS = 10_000;
/** Message type of a sync status (acknowledgement) in the Hocuspocus protocol. */
const SYNC_STATUS_MESSAGE = 8;

/** The parts of a received message the client reads (the provider's `IncomingMessage`). */
type IncomingMessage = { readVarString: () => string; readVarUint: () => number };

/** A document's provider and the server's view of the connection's write access. */
type Attached = {
  provider: HocuspocusProvider;
  denied: string | null;
  /** Read-only as announced at authentication or by a later access message. */
  readOnly: boolean;
  /** An update was refused (sync status "not applied"): the local copy has diverged. */
  refused: boolean;
  /** Waiters to re-check when `refused` changes (the provider emits nothing for it). */
  waiters: Set<() => void>;
};

/**
 * The collab connection of one agent session: one WebSocket, multiplexing the project's root
 * document (where the agent's avatar is published) and every document it reads or writes. The
 * collab server identifies the connection as the agent session, so updates sent through it are
 * recorded with `actor_kind = 'agent'` and source documents follow the same locks as people.
 */
export class AgentCollabClient {
  private readonly socket: HocuspocusProviderWebsocket;
  private readonly providers = new Map<string, { attached: Attached; ready: Promise<Attached> }>();
  private presence: PresencePublisher | null = null;
  private closed = false;
  private socketOpened = false;

  private constructor(private readonly options: AgentCollabOptions) {
    this.socket = new HocuspocusProviderWebsocket({
      url: options.url,
      WebSocketPolyfill: WebSocket,
      // An agent session that loses the server fails its calls instead of retrying forever.
      maxAttempts: 3,
      onOpen: () => {
        this.socketOpened = true;
      },
      onMaxAttemptsFailed: () => {
        this.lost("collab unreachable");
      },
    });
  }

  /** From now on, a dropped connection ends the session instead of reconnecting. */
  private established(): void {
    this.socket.on("disconnect", () => {
      this.lost("collab connection closed");
    });
  }

  /** Connects, opens the project's root document and shows the agent's avatar there. */
  static async connect(options: AgentCollabOptions): Promise<AgentCollabClient> {
    const client = new AgentCollabClient(options);
    try {
      const { provider: root } = await client.provider(options.rootDocId);
      if (!root.awareness) throw new CollabUnavailableError("Root document without awareness");
      client.presence = createPresencePublisher(root.awareness, {
        id: options.sessionId,
        agentId: options.agentId,
        kind: "agent",
        name: options.label,
        avatar: null,
        color: presenceColor("agent", options.sessionId),
      });
      client.established();
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  /** The synced document, opened on first use. */
  async open(docId: string): Promise<Y.Doc> {
    return (await this.provider(docId)).provider.document;
  }

  /**
   * Closes a document opened for a read, so a session that reads many documents does not keep
   * them all. The project's root document stays open (it carries the agent's presence).
   */
  release(docId: string): void {
    if (docId === this.options.rootDocId) return;
    const entry = this.providers.get(docId);
    if (!entry) return;
    this.providers.delete(docId);
    entry.attached.provider.destroy();
  }

  /** Whether a document is open on this connection. */
  isOpen(docId: string): boolean {
    return this.providers.has(docId);
  }

  /**
   * Applies a change to a document and waits until the server has acknowledged it. Fails with
   * `WriteRefusedError`, without changing the document, when the connection is read-only, and
   * when the server refuses the update; the copy is then discarded so no later read sees the
   * refused change.
   */
  async transact(
    docId: string,
    change: (doc: Y.Doc) => void,
    options: { grantWaitMs?: number; beforeChange?: () => Promise<void> } = {},
  ): Promise<void> {
    const attached = await this.provider(docId);
    const { provider } = attached;
    if (attached.refused) {
      this.discard(docId, attached);
      throw new WriteRefusedError(docId);
    }
    // A lock taken after the document was opened reaches the connection as an access message.
    for (
      const until = Date.now() + (options.grantWaitMs ?? 0);
      attached.readOnly && Date.now() < until;
    ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (options.beforeChange) await options.beforeChange();
    // Read-only: refused before anything is applied, so the copy stays as the server has it.
    if (attached.readOnly) throw new WriteRefusedError(docId);
    provider.document.transact(() => {
      change(provider.document);
    }, "agent");
    try {
      await this.until(
        () => attached.refused || !provider.hasUnsyncedChanges,
        attached,
        "acknowledgement",
      );
    } catch (error) {
      // Unknown outcome: never keep a copy that may hold an unacknowledged change.
      this.discard(docId, attached);
      throw error;
    }
    if (attached.refused) {
      this.discard(docId, attached);
      throw new WriteRefusedError(docId);
    }
  }

  /**
   * Drops a document's diverged copy; the next use opens and syncs it again. The project's root
   * document carries the agent's presence and cannot be reopened under it: the connection is
   * given up instead, which ends the session (the next call starts a fresh one).
   */
  private discard(docId: string, attached: Attached): void {
    if (docId === this.options.rootDocId) {
      this.lost("collab refused a write to the project document");
      return;
    }
    if (this.providers.get(docId)?.attached === attached) this.release(docId);
  }

  private lost(reason: string): void {
    if (this.closed) return;
    this.options.onLost?.(reason);
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.presence?.destroy();
    // Destroy removes the local awareness state and flushes it before detaching the route.
    // Do this while the shared socket is still open, even for documents mid-sync.
    for (const { attached } of this.providers.values()) attached.provider.destroy();
    this.providers.clear();
    this.socket.destroy();
  }

  private provider(docId: string): Promise<Attached> {
    if (this.closed) return Promise.reject(new CollabUnavailableError("Collab client closed"));
    const current = this.providers.get(docId);
    if (current) return current.ready;
    const attached = this.attach(docId);
    const ready = this.sync(attached).catch((error: unknown) => {
      if (this.providers.get(docId)?.attached === attached) {
        this.providers.delete(docId);
        attached.provider.destroy();
      }
      throw error;
    });
    this.providers.set(docId, { attached, ready });
    return ready;
  }

  private attach(docId: string): Attached {
    const provider = new HocuspocusProvider({
      websocketProvider: this.socket,
      name: documentName(docId),
      // CLOSE is processed asynchronously. Give each attachment its own routing key so a
      // reopen cannot land on the closing connection or receive its late replies.
      sessionAwareness: true,
      ...(docId === this.options.rootDocId ? {} : { awareness: null }),
      document: new Y.Doc(),
      token: agentCollabToken({
        sessionId: this.options.sessionId,
        sessionSecret: this.options.sessionSecret,
        agentToken: this.options.agentToken,
      }),
      onAuthenticationFailed: ({ reason }) => {
        attached.denied = reason;
        // A refusal after the document opened means access was revoked meanwhile.
        if (provider.isSynced) this.lost(`collab refused access: ${reason}`);
      },
    });
    const attached: Attached = {
      provider,
      denied: null,
      readOnly: false,
      refused: false,
      waiters: new Set(),
    };
    provider.on("authenticated", ({ scope }: { scope: string }) => {
      attached.readOnly = scope === "readonly";
    });
    provider.on("stateless", ({ payload }: { payload: string }) => {
      let json: unknown;
      try {
        json = JSON.parse(payload);
      } catch {
        return;
      }
      const access = CollabAccessMessage.safeParse(json);
      if (access.success) attached.readOnly = access.data.readOnly;
    });
    // The provider ignores a "not applied" sync status; it is the server refusing an update.
    provider.on("message", ({ message }: { message: IncomingMessage }) => {
      message.readVarString();
      // Status 1 is "applied"; 0 (written the same way as a varint or varuint) is a refusal.
      if (message.readVarUint() !== SYNC_STATUS_MESSAGE) return;
      if (message.readVarUint() !== 1) {
        attached.refused = true;
        for (const waiter of attached.waiters) waiter();
      }
    });
    provider.attach();
    return attached;
  }

  private async sync(attached: Attached): Promise<Attached> {
    await this.until(
      () => attached.provider.isSynced || attached.denied !== null,
      attached,
      "sync",
    );
    if (attached.denied !== null) {
      throw new CollabUnavailableError(`Collab refused the document: ${attached.denied}`);
    }
    return attached;
  }

  private until(check: () => boolean, attached: Attached, what: string): Promise<void> {
    const { provider } = attached;
    const timeoutMs = this.options.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      if (check()) {
        resolve();
        return;
      }
      const events = ["synced", "unsyncedChanges", "authenticationFailed"] as const;
      const onEvent = () => {
        if (!check()) return;
        done();
        resolve();
      };
      const onDestroy = () => {
        done();
        reject(new CollabUnavailableError("Collab document closed"));
      };
      const timer = setTimeout(() => {
        done();
        if (!this.socketOpened) reject(new ConflictError("Collab server unreachable"));
        else reject(new CollabUnavailableError(`Timed out waiting for collab ${what}`));
      }, timeoutMs);
      const done = () => {
        clearTimeout(timer);
        provider.off("destroy", onDestroy);
        for (const event of events) provider.off(event, onEvent);
        attached.waiters.delete(onEvent);
      };
      for (const event of events) provider.on(event, onEvent);
      provider.on("destroy", onDestroy);
      attached.waiters.add(onEvent);
    });
  }
}
