import { OutgoingMessage } from "@hocuspocus/server";
import {
  subscribeAccessEvents,
  type AccessChangedEvent,
  type AccessEventSubscriber,
} from "@virta/schema/access-events";
import { discardQueuedMessages, replaceSocket } from "./hocuspocus-internals";
import { announceAccessMode, setAccessMode } from "./lock-enforcement";
import { writeLog, type LogEntry } from "./persistence";
import { isSourceDoc } from "./subdocs";
import { accessReadOnly } from "./write-gate";
import type { AccessCheck, AccessVerdict, ConnectionContext, DenialReason } from "./auth";
import type { SocketGate } from "./socket-gate";
import type {
  Connection,
  ConnectionConfiguration,
  Extension,
  WebSocketLike,
} from "@hocuspocus/server";

/**
 * Keeps the authorization of open connections current (10 · Roles, 14 · Security).
 *
 * `onAuthenticate` decides once per connection; afterwards access can change while the socket
 * stays open (logout, session expiry, member removal, role downgrade, guest or override change).
 * Every user connection is registered here from `onAuthenticate` on and re-checked:
 *
 * - when the API publishes an access event naming its user, project or workspace (Redis pub/sub);
 * - after the subscriber reconnects, because events published meanwhile are lost;
 * - periodically, staggered, so a missed event never keeps access for long.
 *
 * Connections sharing a session and an owner form one group with one check. A group never runs
 * two checks at once: events arriving during a check are coalesced into one follow-up check, and
 * a started check is never discarded, so its denial always applies. Checks run with bounded
 * concurrency. Independently of events and check latency, a connection whose access has not been
 * verified successfully for `deadlineMs` (wall clock) fails closed: it becomes read-only and its
 * WebSocket is closed, so the client reconnects and authenticates from scratch. The same happens
 * after `maxFailures` consecutive failed checks (Redis or Postgres unavailable).
 *
 * A re-check reads the session (without renewing it) and the role from the source of truth, then:
 * - access gone: the client gets the usual permission-denied message (`unauthenticated` or
 *   `forbidden`, which the web client already shows as access lost) and the document connection
 *   is cut off: queued messages are discarded, nothing is sent on it any more, its awareness is
 *   removed and later awareness from it is ignored (hocuspocus-internals.ts). A dead session
 *   denies every connection on the WebSocket opened with it, then closes the WebSocket once;
 * - role changed: `role`/`canWrite` are updated in place and the connection switches to
 *   read-only or back with the same access message as lock changes (lock-enforcement.ts). A user
 *   downgraded to viewer loses write access even while holding a source lock.
 *
 * Opening connections: an event concerning a connection that is being authorized or set up
 * (between `onAuthenticate` and its registration on the document) holds every message of that
 * connection (its address on the socket, socket-gate.ts) and delays its incoming messages until the follow-up
 * check decides: nothing (authentication reply, document state, awareness) reaches the client
 * without a decision taken after the event.
 *
 * Scope notes: archiving a project re-checks its connections, but the spec gives archived
 * projects no access rule of their own and the API keeps serving them, so archive does not change
 * access. Guest and override changes publish an event like membership changes. Expiry (session
 * TTL, absolute lifetime, a role that ends) is enforced by the periodic re-check and the deadline, never by an event.
 *
 * Subdocuments are authorized against their root project or library, so they follow it. Service
 * connections have no session or role and are never re-checked.
 */

/** A dedicated Redis subscriber connection; `ready` fires after every (re)connection (ioredis). */
export interface AccessRevalidationSubscriber extends AccessEventSubscriber {
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  on(event: "ready", listener: () => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "ready", listener: () => void): unknown;
}

export type AccessRevalidationOptions = {
  check: AccessCheck;
  subscriber: AccessRevalidationSubscriber;
  /** Re-applies the lock rule to a source subdocument after a promotion. */
  locks: { reapply(context: ConnectionContext): Promise<void> };
  /** Periodic re-check interval (each group is checked once per interval, staggered). */
  intervalMs: number;
  /** Longest time a connection keeps access without a successful check; above `intervalMs`. */
  deadlineMs: number;
  /** Consecutive failed checks after which a connection is closed (fail closed). */
  maxFailures: number;
  /** Checks running at the same time, at most. */
  maxConcurrentChecks?: number;
  /** Access events channel; override only in tests. */
  channel?: string;
  log?: (entry: LogEntry) => void;
};

/** Close codes: session gone, access gone, access could not be verified (try again later). */
export const CLOSE_UNAUTHENTICATED = 4401;
export const CLOSE_FORBIDDEN = 4403;
export const CLOSE_CHECK_FAILED = 1013;

const DEFAULT_MAX_CONCURRENT_CHECKS = 16;
/** Recent events kept to tell whether one arrived while a connection was being authorized. */
const RECENT_EVENTS = 1024;
/** Periodic checks are spread over the last quarter of the interval. */
const STAGGER = 0.25;
const WS_CLOSING = 2;

/** Whom a group of connections belongs to, as access events name it. */
export type AccessScope = { userId: string; workspaceId: string; projectId: string | null };

type OkVerdict = Extract<AccessVerdict, { ok: true }>;

/** One user document connection, from `onAuthenticate` until it closes or loses access. */
export type AccessEntry = {
  readonly group: AccessGroup;
  readonly gate: SocketGate;
  /** Address of its messages on the socket: document name and provider session. */
  readonly address: string;
  /** The configuration the connection is created with, until it exists. */
  readonly config: ConnectionConfiguration;
  /** Mode announced to the client when authentication succeeded. */
  readonly announcedReadOnly: boolean;
  /** Set once Hocuspocus has registered the connection (first hook that sees it). */
  connection: Connection<ConnectionContext> | null;
  context: ConnectionContext;
  /** Start time of the last successful verification (wall clock). */
  verifiedAt: number;
  /** A verdict reached before the connection existed, applied when it does. */
  pending: OkVerdict | null;
  /** Its document's messages are held until the next check decides. */
  held: boolean;
  settled: Promise<void>;
  settle: () => void;
  /** Access lost; the connection is cut off as soon as it exists. */
  revoked: DenialReason | null;
  /** The permission-denied message has been sent. */
  denied: boolean;
  /** Closed for a failed or overdue verification. */
  failed: boolean;
};

/** Connections sharing a session and an owner: they share every check. */
export type AccessGroup = {
  readonly key: string;
  readonly scope: AccessScope;
  readonly subject: Pick<ConnectionContext, "actor" | "owner" | "sessionId">;
  readonly entries: Set<AccessEntry>;
  /** Next periodic check (wall clock). */
  dueAt: number;
  running: boolean;
  queued: boolean;
  /** Something changed while a check was running: check again when it ends. */
  followUp: boolean;
  failures: number;
};

/** True when an event concerns this scope; `null` stands for "anything may have changed". */
export function concerns(scope: AccessScope, event: AccessChangedEvent | null): boolean {
  if (event === null) return true;
  if (event.userId !== undefined) return event.userId === scope.userId;
  if (event.projectId !== undefined) return event.projectId === scope.projectId;
  return event.workspaceId === scope.workspaceId;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

function checkKey(context: ConnectionContext): string {
  const owner =
    context.owner.kind === "project" ? context.owner.projectId : context.owner.libraryId;
  const subject =
    context.actor.kind === "agent"
      ? `agent:${context.actor.agentSessionId}`
      : (context.sessionId ?? "");
  return `${subject}\0${context.owner.kind}:${owner}`;
}

/** Stands in for the socket of a cut-off connection: whatever it still tries to send is dropped. */
export const CLOSED_SOCKET: WebSocketLike = {
  readyState: 3,
  send: () => undefined,
  close: () => undefined,
};

type Index = Map<string, Set<AccessGroup>>;

function addTo(index: Index, key: string | null, group: AccessGroup): void {
  if (key === null) return;
  let set = index.get(key);
  if (!set) {
    set = new Set();
    index.set(key, set);
  }
  set.add(group);
}

function removeFrom(index: Index, key: string | null, group: AccessGroup): void {
  if (key === null) return;
  const set = index.get(key);
  if (!set) return;
  set.delete(group);
  if (set.size === 0) index.delete(key);
}

export class AccessRevalidation {
  private readonly groups = new Map<string, AccessGroup>();
  private readonly byUser: Index = new Map();
  private readonly byProject: Index = new Map();
  private readonly byWorkspace: Index = new Map();
  /** Registered connections per WebSocket: they share its session cookie. */
  private readonly bySocket = new Map<SocketGate, Set<AccessEntry>>();
  private readonly queue: AccessGroup[] = [];
  private readonly recent: (AccessChangedEvent | null)[] = [];
  private readonly log: (entry: LogEntry) => void;
  private readonly maxConcurrent: number;
  private unsubscribe: (() => Promise<void>) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private events = 0;
  private active = 0;
  private checks = 0;
  private readonly onReady = () => {
    this.handleEvent(null);
  };

  constructor(private readonly options: AccessRevalidationOptions) {
    this.log = options.log ?? writeLog;
    this.maxConcurrent = options.maxConcurrentChecks ?? DEFAULT_MAX_CONCURRENT_CHECKS;
  }

  /** Subscribes to access events and starts the periodic re-check; call before accepting connections. */
  async start(): Promise<void> {
    this.options.subscriber.on("ready", this.onReady);
    this.unsubscribe = await subscribeAccessEvents(
      this.options.subscriber,
      (event) => {
        this.handleEvent(event);
      },
      this.options.channel,
    );
    const { intervalMs, deadlineMs } = this.options;
    const tickMs = Math.max(10, Math.min(1000, Math.min(intervalMs, deadlineMs - intervalMs) / 4));
    this.timer = setInterval(() => {
      this.tick();
    }, tickMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.options.subscriber.off("ready", this.onReady);
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    for (const group of this.groups.values()) {
      for (const entry of group.entries) entry.settle();
    }
    this.groups.clear();
    this.byUser.clear();
    this.byProject.clear();
    this.byWorkspace.clear();
    this.bySocket.clear();
    this.queue.length = 0;
    if (unsubscribe) await unsubscribe();
  }

  /** Read before authorizing a connection and pass to `register`. */
  opening(): { since: number; startedAt: number } {
    return { since: this.events, startedAt: Date.now() };
  }

  /**
   * Registers a just-authorized user connection, from `onAuthenticate`. When an event that may
   * concern it arrived since `opening()`, its document is held until a new check decides.
   * Returns the context to hand to Hocuspocus.
   */
  register(
    context: ConnectionContext,
    opening: {
      since: number;
      startedAt: number;
      config: ConnectionConfiguration;
      gate: SocketGate;
      address: string;
    },
  ): ConnectionContext {
    if (context.actor.kind === "service" || context.scope === undefined) return context;
    const scope: AccessScope = { userId: context.actor.userId, ...context.scope };
    const group = this.groupFor(context, scope);
    const entry: AccessEntry = {
      group,
      gate: opening.gate,
      address: opening.address,
      config: opening.config,
      announcedReadOnly: opening.config.readOnly,
      connection: null,
      context,
      verifiedAt: opening.startedAt,
      pending: null,
      held: false,
      settled: Promise.resolve(),
      settle: () => undefined,
      revoked: null,
      denied: false,
      failed: false,
    };
    group.entries.add(entry);
    let onSocket = this.bySocket.get(entry.gate);
    if (!onSocket) {
      onSocket = new Set();
      this.bySocket.set(entry.gate, onSocket);
    }
    onSocket.add(entry);
    if (this.missedSince(opening.since, scope)) {
      this.hold(entry);
      this.request(group);
    }
    return { ...context, authorization: entry };
  }

  /** Hocuspocus extension binding registered entries to their connections. */
  readonly extension: Extension<ConnectionContext> = {
    beforeHandleMessage: async ({ context, connection }) => {
      const entry = context.authorization;
      if (!entry) return;
      await this.bind(entry, connection, context);
      // An event arrived while the connection was opening: wait for the decision.
      await entry.settled;
    },
    connected: async ({ context, connection }) => {
      const entry = context.authorization;
      if (entry) await this.bind(entry, connection, context);
    },
    beforeHandleAwareness: ({ context, states }) => {
      const entry = context?.authorization;
      if (entry && (entry.revoked !== null || entry.failed)) states.clear();
      return Promise.resolve();
    },
  };

  /** Number of registered connections; for tests and diagnostics. */
  trackedCount(): number {
    let count = 0;
    for (const group of this.groups.values()) count += group.entries.size;
    return count;
  }

  /** Number of checks started so far; for tests and diagnostics. */
  checksStarted(): number {
    return this.checks;
  }

  private groupFor(context: ConnectionContext, scope: AccessScope): AccessGroup {
    const key = checkKey(context);
    const existing = this.groups.get(key);
    if (existing) return existing;
    const group: AccessGroup = {
      key,
      scope,
      subject: { actor: context.actor, owner: context.owner, sessionId: context.sessionId },
      entries: new Set(),
      dueAt: Date.now() + this.stagger(),
      running: false,
      queued: false,
      followUp: false,
      failures: 0,
    };
    this.groups.set(key, group);
    addTo(this.byUser, scope.userId, group);
    addTo(this.byProject, scope.projectId, group);
    addTo(this.byWorkspace, scope.workspaceId, group);
    return group;
  }

  private remove(entry: AccessEntry): void {
    const { group } = entry;
    const onSocket = this.bySocket.get(entry.gate);
    if (onSocket?.delete(entry) && onSocket.size === 0) this.bySocket.delete(entry.gate);
    if (!group.entries.delete(entry) || group.entries.size > 0) return;
    if (this.groups.get(group.key) !== group) return;
    this.groups.delete(group.key);
    removeFrom(this.byUser, group.scope.userId, group);
    removeFrom(this.byProject, group.scope.projectId, group);
    removeFrom(this.byWorkspace, group.scope.workspaceId, group);
  }

  private stagger(): number {
    return this.options.intervalMs * (1 - STAGGER * Math.random());
  }

  private missedSince(since: number, scope: AccessScope): boolean {
    const missed = this.events - since;
    if (missed === 0) return false;
    if (missed > this.recent.length) return true;
    return this.recent.slice(-missed).some((event) => concerns(scope, event));
  }

  private affected(event: AccessChangedEvent | null): Iterable<AccessGroup> {
    if (event === null) return this.groups.values();
    if (event.userId !== undefined) return this.byUser.get(event.userId) ?? [];
    if (event.projectId !== undefined) return this.byProject.get(event.projectId) ?? [];
    if (event.workspaceId !== undefined) return this.byWorkspace.get(event.workspaceId) ?? [];
    return [];
  }

  private handleEvent(event: AccessChangedEvent | null): void {
    this.events += 1;
    this.recent.push(event);
    if (this.recent.length > RECENT_EVENTS) this.recent.shift();
    for (const group of this.affected(event)) {
      for (const entry of group.entries) {
        if (entry.connection === null) this.hold(entry);
      }
      this.request(group);
    }
  }

  /** Every entry past its deadline fails closed; every group due is checked. */
  private tick(): void {
    const now = Date.now();
    for (const group of this.groups.values()) {
      for (const entry of group.entries) {
        if (entry.connection === null && entry.gate.readyState >= WS_CLOSING) {
          // The socket closed before Hocuspocus registered the connection.
          this.remove(entry);
          entry.settle();
        } else if (now - entry.verifiedAt >= this.options.deadlineMs) {
          this.failClosed(entry, "Access was not re-verified in time, closing the connection");
        }
      }
      if (group.entries.size > 0 && now >= group.dueAt) this.request(group);
    }
  }

  private request(group: AccessGroup): void {
    if (group.running) {
      group.followUp = true;
      return;
    }
    if (group.queued) return;
    group.queued = true;
    this.queue.push(group);
    this.pump();
  }

  private pump(): void {
    while (this.active < this.maxConcurrent) {
      const group = this.queue.shift();
      if (!group) return;
      group.queued = false;
      if (group.entries.size === 0) continue;
      void this.run(group);
    }
  }

  private async run(group: AccessGroup): Promise<void> {
    group.running = true;
    group.followUp = false;
    this.active += 1;
    this.checks += 1;
    const startedAt = Date.now();
    group.dueAt = startedAt + this.stagger();
    try {
      let verdict: AccessVerdict;
      try {
        verdict = await this.options.check(group.subject);
      } catch (error) {
        this.failed(group, startedAt, error);
        return;
      }
      group.failures = 0;
      // Connections authorized after this check started already hold a newer decision.
      const covered = [...group.entries].filter((entry) => entry.verifiedAt <= startedAt);
      if (!verdict.ok) {
        for (const entry of covered) this.revoke(entry, verdict.reason);
        return;
      }
      await Promise.all(
        covered.map(async (entry) => {
          entry.verifiedAt = startedAt;
          await this.apply(entry, verdict);
          // An event during this check needs the follow-up before held messages may flow.
          if (!group.followUp) this.release(entry);
        }),
      );
    } finally {
      group.running = false;
      this.active -= 1;
      if (group.followUp) this.request(group);
      this.pump();
    }
  }

  private failed(group: AccessGroup, startedAt: number, error: unknown): void {
    group.failures += 1;
    const closing = group.failures >= this.options.maxFailures;
    this.log({
      level: closing ? "error" : "warn",
      message: closing
        ? "Access could not be verified repeatedly, closing the connection"
        : "Re-checking access failed",
      failures: group.failures,
      error: errorMessage(error),
    });
    const covered = [...group.entries].filter((entry) => entry.verifiedAt <= startedAt);
    if (closing) {
      for (const entry of covered) this.failClosed(entry);
    } else if (covered.some((entry) => entry.held)) {
      // Opening connections wait for this decision: retry now rather than at the next period.
      group.followUp = true;
    }
  }

  private async bind(
    entry: AccessEntry,
    connection: Connection<ConnectionContext>,
    context: ConnectionContext,
  ): Promise<void> {
    if (entry.connection !== null) return;
    entry.connection = connection;
    entry.context = context;
    connection.onClose(() => {
      this.remove(entry);
      if (!entry.held) return;
      // Closed while waiting for a decision: nothing held for it may be sent any more.
      entry.held = false;
      entry.gate.unblock(entry.address);
      entry.settle();
    });
    if (entry.revoked !== null) {
      this.cutOff(entry, entry.revoked);
      return;
    }
    if (entry.failed) {
      connection.readOnly = true;
      return;
    }
    // A decision taken after authentication changed the mode the connection opened with: the
    // client still believes the announced one.
    if (accessReadOnly(connection) !== entry.announcedReadOnly) announceAccessMode(connection);
    if (entry.pending) {
      const verdict = entry.pending;
      entry.pending = null;
      await this.apply(entry, verdict);
    }
  }

  private async apply(entry: AccessEntry, verdict: OkVerdict): Promise<void> {
    const { connection, context } = entry;
    if (connection === null) {
      // Not created yet: it opens with this mode, and `bind` updates its context.
      if (!verdict.canWrite) entry.config.readOnly = true;
      entry.pending = verdict;
      return;
    }
    const changed = context.role !== verdict.role || context.canWrite !== verdict.canWrite;
    context.role = verdict.role;
    context.canWrite = verdict.canWrite;
    if (!verdict.canWrite) {
      setAccessMode(connection, true);
    } else if (!isSourceDoc(context.docKind)) {
      setAccessMode(connection, false);
    } else if (changed) {
      // Sources stay writable only for the lock holder: let lock enforcement decide.
      await this.options.locks.reapply(context);
    }
  }

  private hold(entry: AccessEntry): void {
    if (entry.held || entry.revoked !== null || entry.failed) return;
    entry.held = true;
    entry.gate.hold(entry.address);
    entry.settled = new Promise((resolve) => {
      entry.settle = resolve;
    });
  }

  private release(entry: AccessEntry): void {
    if (!entry.held) return;
    entry.held = false;
    entry.gate.release(entry.address);
    entry.settle();
  }

  /**
   * A dead session ends every connection on the sockets opened with it: each one gets its denial
   * first, then the socket closes once.
   */
  private revoke(entry: AccessEntry, reason: DenialReason): void {
    if (reason === "forbidden") {
      this.deny(entry, reason);
      return;
    }
    const { gate } = entry;
    this.deny(entry, reason);
    for (const other of [...(this.bySocket.get(gate) ?? [])]) this.deny(other, reason);
    gate.close(CLOSE_UNAUTHENTICATED, reason);
  }

  private deny(entry: AccessEntry, reason: DenialReason): void {
    if (entry.revoked !== null || entry.failed) return;
    entry.revoked = reason;
    entry.held = false;
    this.remove(entry);
    this.log({
      level: "warn",
      message: "Access revoked on an open connection",
      docId: entry.context.docId,
      reason,
    });
    if (entry.connection !== null) {
      this.cutOff(entry, reason);
    } else {
      // Nothing else for this connection may reach the client; it is cut off once it exists.
      entry.gate.block(entry.address);
      entry.config.readOnly = true;
      this.sendDenial(entry, reason);
    }
    entry.settle();
  }

  private sendDenial(entry: AccessEntry, reason: DenialReason): void {
    if (entry.denied) return;
    entry.denied = true;
    const denied = new OutgoingMessage(entry.address).writePermissionDenied(reason);
    entry.gate.sendDirect(denied.toUint8Array());
  }

  /**
   * Ends a document connection that lost access. Hocuspocus would keep processing its queued
   * messages after `close` and answer them on the shared socket, so the queue is discarded and
   * the connection's socket is replaced: anything still in flight is dropped.
   */
  private cutOff(entry: AccessEntry, reason: DenialReason): void {
    const { connection, gate } = entry;
    if (connection === null) return;
    connection.readOnly = true;
    discardQueuedMessages(connection);
    gate.unblock(entry.address);
    this.sendDenial(entry, reason);
    const code = reason === "unauthenticated" ? CLOSE_UNAUTHENTICATED : CLOSE_FORBIDDEN;
    connection.close({ code, reason });
    replaceSocket(connection, CLOSED_SOCKET);
  }

  /** Access could not be verified: read-only, and the WebSocket closes so the client starts over. */
  private failClosed(entry: AccessEntry, message?: string): void {
    if (entry.failed || entry.revoked !== null) return;
    entry.failed = true;
    entry.held = false;
    this.remove(entry);
    if (message) {
      this.log({ level: "error", message, docId: entry.context.docId });
    }
    if (entry.connection) entry.connection.readOnly = true;
    else entry.config.readOnly = true;
    entry.gate.block(entry.address);
    entry.gate.close(CLOSE_CHECK_FAILED, "access_check_failed");
    entry.settle();
  }
}
