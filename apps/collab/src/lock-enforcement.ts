import {
  subscribeLockEvents,
  type LockLease,
  type LockSubscriber,
} from "@virta/schema/lock-registry";
import {
  LOCK_EVENTS_CHANNEL,
  lockKey,
  type CollabAccessMessage,
  type LockEvent,
  type LockHolder,
} from "@virta/schema/locks";
import { isSourceDoc } from "./subdocs";
import { accessReadOnly, addWriteVeto } from "./write-gate";
import type { Actor, ConnectionContext, DocOwner } from "./auth";
import type { LogEntry } from "./persistence";
import type { Connection, ConnectionConfiguration, Extension } from "@hocuspocus/server";

/**
 * Lock enforcement on page and component source subdocuments (10 · Multiplayer, 14 · ADR #14).
 *
 * A connection to a source subdocument is writable only when the role allows editing AND its
 * actor holds the object lock in the registry; everyone else is read-only and still receives
 * every update live. Other documents (project, library) ignore locks.
 *
 * Mode switches happen on the live connection, without reconnecting: Hocuspocus checks
 * `Connection.readOnly` for every sync message it processes, so the flag is flipped in place and
 * the client is told with a stateless `CollabAccessMessage` (the protocol has no message to
 * change the scope announced at authentication).
 *
 * Ordering: each connection's messages are processed strictly in arrival order, and an update is
 * applied whole if the connection is writable when the server processes it, or rejected whole
 * (sync status "not applied") otherwise. Updates processed before a switch to read-only stay
 * applied; later ones are rejected, after the access message has been sent on the same socket.
 * The server document therefore only ever contains complete updates, every client receives the
 * same stream, and nothing diverges server side; a client that lost the lock must branch or drop
 * its unsynced local edits (10 · Multiplayer, offline changes).
 *
 * Lock identity is the actor: a user holding the lock can write from every tab (Yjs merges them).
 * Service connections carry no actor identity, so they never hold a lock and only read sources.
 *
 * State: a lease read (holder and remaining TTL, `registry.lease`) when a connection authenticates
 * sets the scope announced to the client. Its writes, though, wait for a second read made once the
 * connection is tracked (on its first sync message, or when Hocuspocus registers it, whichever
 * comes first): from then on lock events reach it, so a release or reassignment published while
 * the document was loading is never missed. Lock events arrive on a dedicated subscriber
 * connection. A failed read switches the group to read-only (fail closed) and is retried.
 *
 * Lease deadline: a write grant is valid only until min(end of the lease that was read,
 * read + `maxGrantMs`), on this process's monotonic clock (measured from the moment the read was
 * sent, so never later than the real expiry; no wall clocks of different machines are compared).
 * Every sync message of a writable connection is checked against it locally (no Redis round trip
 * per update), so a lock that expired is enforced even when the sweeper's `expired` event is late
 * or lost. The check runs again at the moment the update is applied (write-gate.ts), with no
 * await in between: an update that waited in the hooks past the deadline is refused too. While a member writes, the lease is read again halfway to the deadline (or at it when
 * it is close), so a heartbeat (renewals emit no event) keeps the holder writable without a gap.
 *
 * Bound: whatever happens to pub/sub (a delayed or lost `released`/`acquired` event, another collab
 * instance), a grant this process cached stops accepting writes at most `maxGrantMs` (default
 * 3 s) after the lock was released, reassigned or expired; usually the event does it at once.
 * Lock identity is the user (a re-acquire by the same user continues the grant), so comparing
 * holders on every read is the fence. Lock events carry no lease: `acquired` grants writes once
 * the new lease has been read. A lease that is still positive but already over when its read
 * returns is read again after `minRefreshMs`, so a renewed holder never stays read-only.
 *
 * Grant margin: a read-only connection is granted writes only when at least `minRefreshMs` of the
 * grant is left; a writer keeps its grant until the deadline. The deadline is conservative (a
 * slow read ends it before the lock does), so the read made when a holder turns read-only at its
 * deadline can still find the last milliseconds of a lease that was not renewed: granting them
 * would switch the client back to writable for an instant, then read-only again.
 *
 * Subscriber loss: while the subscriber is disconnected events are lost, so every cached grant is
 * dropped at once (all source connections read-only) and nothing is granted until it has
 * subscribed again and every tracked object has been read again.
 */

/** Lock registry reads needed here (satisfied by `LockRegistry`). */
export type LockReader = {
  lease(projectId: string, objectId: string): Promise<LockLease | null>;
};

/**
 * A dedicated Redis subscriber connection (ioredis): `ready` fires after every (re)connection,
 * `close` whenever the connection is lost.
 */
export interface LockEventSubscriber extends LockSubscriber {
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  on(event: "ready" | "close", listener: () => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "ready" | "close", listener: () => void): unknown;
}

export type LockEnforcementOptions = {
  registry: LockReader;
  subscriber: LockEventSubscriber;
  /** Lock events channel; override only in tests. */
  channel?: string;
  log?: (entry: LogEntry) => void;
  /** Monotonic clock in milliseconds; override only in tests. */
  now?: () => number;
  /** Shortest wait between two lease reads of a lock (and between retries after a failed read). */
  minRefreshMs?: number;
  /**
   * Longest time a lease read grants writes, whatever the lock's TTL (bounds stale grants). At
   * least twice `minRefreshMs`.
   */
  maxGrantMs?: number;
};

const DEFAULT_MIN_REFRESH_MS = 1000;
const DEFAULT_MAX_GRANT_MS = 3000;

type ModeInput = Pick<ConnectionContext, "actor" | "docKind" | "canWrite">;

/** True when `actor` is the lock holder. */
export function holdsLock(actor: Actor, holder: LockHolder | null): boolean {
  if (holder === null) return false;
  if (actor.kind === "user") return holder.actorKind === "user" && holder.actorId === actor.userId;
  // An agent session holds locks as itself, apart from the user it acts for.
  if (actor.kind === "agent") {
    return holder.actorKind === "agent" && holder.actorId === actor.agentSessionId;
  }
  return false;
}

/** Effective write access: the role must allow writing, and source documents need the lock. */
export function isWritable(context: ModeInput, holder: LockHolder | null): boolean {
  if (!context.canWrite) return false;
  if (!isSourceDoc(context.docKind)) return true;
  return holdsLock(context.actor, holder);
}

/** Lock keys are scoped by the document's root owner: the project, or the library. */
export function lockScopeOf(owner: DocOwner): string {
  return owner.kind === "project" ? owner.projectId : owner.libraryId;
}

/** Holder after an event: the new holder on `acquired`, nobody otherwise. */
export function holderAfter(event: LockEvent): LockHolder | null {
  return event.type === "acquired" ? event.holder : null;
}

/**
 * Switches a live connection's write access in place and tells the client with a stateless
 * `CollabAccessMessage`; nothing is sent when the mode does not change.
 */
export function setAccessMode(connection: Connection<ConnectionContext>, readOnly: boolean): void {
  if (accessReadOnly(connection) === readOnly) return;
  connection.readOnly = readOnly;
  announceAccessMode(connection);
}

/** Tells the client the connection's current write access, changed or not. */
export function announceAccessMode(connection: Connection<ConnectionContext>): void {
  const message: CollabAccessMessage = { type: "access", readOnly: accessReadOnly(connection) };
  connection.sendStateless(JSON.stringify(message));
}

type Tracked = {
  connection: Connection<ConnectionContext>;
  context: ConnectionContext;
  /** Settles once the lease read made after tracking has decided the connection's mode. */
  ready: Promise<void>;
};

/** Connections of one locked object on this process. */
type Group = {
  scopeId: string;
  objectId: string;
  /** Counts events and subscriber losses, to discard reads that started before them. */
  version: number;
  members: Set<Tracked>;
  /** Holder from the last read or event; it writes only until `deadline`. */
  holder: LockHolder | null;
  /** End of the holder's lease on the monotonic clock; 0 when no lease is known. */
  deadline: number;
  /** Next lease read (or retry). */
  timer: ReturnType<typeof setTimeout> | null;
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

function defaultLog(entry: LogEntry): void {
  const { level, message, ...rest } = entry;
  process.stderr.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), message, ...rest })}\n`,
  );
}

export class LockEnforcement {
  private readonly groups = new Map<string, Group>();
  private readonly tracked = new WeakMap<Connection<ConnectionContext>, Tracked>();
  private readonly log: (entry: LogEntry) => void;
  private readonly now: () => number;
  private readonly minRefreshMs: number;
  private readonly maxGrantMs: number;
  private readonly channel: string;
  private unsubscribe: (() => Promise<void>) | null = null;
  /** Lock events are being received; without them no grant can be trusted. */
  private subscribed = false;
  /** Counts subscriber losses, to discard work that started before one. */
  private epoch = 0;
  private readonly onReady = () => {
    void this.resubscribe();
  };
  private readonly onClose = () => {
    this.failClosed();
  };

  constructor(private readonly options: LockEnforcementOptions) {
    this.log = options.log ?? defaultLog;
    this.now = options.now ?? (() => performance.now());
    this.minRefreshMs = options.minRefreshMs ?? DEFAULT_MIN_REFRESH_MS;
    this.maxGrantMs = options.maxGrantMs ?? DEFAULT_MAX_GRANT_MS;
    // A read-only holder is granted only `minRefreshMs` before the end of a fresh grant: with
    // less room than that for the read's round trip it would never be granted.
    if (this.maxGrantMs < 2 * this.minRefreshMs) {
      throw new Error("maxGrantMs must be at least twice minRefreshMs");
    }
    this.channel = options.channel ?? LOCK_EVENTS_CHANNEL;
  }

  /** Subscribes to lock events; call before accepting connections. */
  async start(): Promise<void> {
    const { subscriber } = this.options;
    subscriber.on("ready", this.onReady);
    subscriber.on("close", this.onClose);
    const epoch = this.epoch;
    this.unsubscribe = await subscribeLockEvents(
      subscriber,
      (event) => {
        this.handleEvent(event);
      },
      this.channel,
    );
    if (epoch === this.epoch) this.subscribed = true;
  }

  async stop(): Promise<void> {
    this.options.subscriber.off("ready", this.onReady);
    this.options.subscriber.off("close", this.onClose);
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    this.subscribed = false;
    for (const group of this.groups.values()) this.cancelTimer(group);
    this.groups.clear();
    if (unsubscribe) await unsubscribe();
  }

  /**
   * Sets the scope announced to a just-authenticated connection. Its writes still wait for the
   * lease read made once it is tracked (see `enter`). A registry failure or a lost subscriber fails
   * closed (read-only); the read after tracking and the next reseed correct it.
   */
  async authorize(context: ConnectionContext, config: ConnectionConfiguration): Promise<void> {
    if (!isSourceDoc(context.docKind)) return;
    config.readOnly = true;
    if (!this.subscribed) return;
    const epoch = this.epoch;
    const startedAt = this.now();
    let lease: LockLease | null = null;
    try {
      lease = await this.options.registry.lease(lockScopeOf(context.owner), context.docId);
    } catch (error) {
      this.log({
        level: "warn",
        message: "Reading the lock failed, opening read-only",
        docId: context.docId,
        error: errorMessage(error),
      });
    }
    if (lease === null || epoch !== this.epoch || !this.subscribed) return;
    const deadline = startedAt + Math.min(lease.ttlMs, this.maxGrantMs);
    if (!isWritable(context, lease.holder) || deadline - this.now() < this.minRefreshMs) return;
    config.readOnly = false;
  }

  /** Hocuspocus extension tracking source subdocument connections and checking their leases. */
  readonly extension: Extension<ConnectionContext> = {
    connected: async ({ context, connection }) => {
      if (!isSourceDoc(context.docKind)) return;
      await this.enter(connection, context);
    },
    // Runs right before Hocuspocus checks `readOnly` for a sync message (step 2 or update).
    // Hocuspocus processes messages queued during authentication before `connected`, so the first
    // one tracks the connection and waits for the lease read.
    beforeSync: async ({ context, connection }) => {
      if (!isSourceDoc(context.docKind)) return;
      await this.enter(connection, context);
      this.enforceLease(context, connection);
    },
  };

  /**
   * Re-applies the lock rule to the connections of a source subdocument after a role change
   * (access-revalidation.ts updates `canWrite` in place): reads the lease again, so a promoted
   * lock holder regains write access and a downgraded one keeps none.
   */
  async reapply(context: ConnectionContext): Promise<void> {
    if (!isSourceDoc(context.docKind)) return;
    const group = this.groups.get(lockKey(lockScopeOf(context.owner), context.docId));
    if (group) await this.refresh(group);
  }

  /** Number of tracked connections; for tests and diagnostics. */
  trackedCount(): number {
    let count = 0;
    for (const group of this.groups.values()) count += group.members.size;
    return count;
  }

  /** Tracks a connection once and reads the lease for it; resolves when its mode is decided. */
  private enter(
    connection: Connection<ConnectionContext>,
    context: ConnectionContext,
  ): Promise<void> {
    const known = this.tracked.get(connection);
    if (known) return known.ready;
    const tracked: Tracked = { connection, context, ready: Promise.resolve() };
    this.tracked.set(connection, tracked);
    addWriteVeto(connection, () => this.enforceLease(context, connection));
    const group = this.track(tracked);
    tracked.ready = this.refresh(group);
    return tracked.ready;
  }

  private track(tracked: Tracked): Group {
    const scopeId = lockScopeOf(tracked.context.owner);
    const objectId = tracked.context.docId;
    const key = lockKey(scopeId, objectId);
    let group = this.groups.get(key);
    if (!group) {
      group = {
        scopeId,
        objectId,
        version: 0,
        members: new Set(),
        holder: null,
        deadline: 0,
        timer: null,
      };
      this.groups.set(key, group);
    }
    group.members.add(tracked);
    const owner = group;
    tracked.connection.onClose(() => {
      owner.members.delete(tracked);
      if (owner.members.size === 0 && this.groups.get(key) === owner) {
        this.cancelTimer(owner);
        this.groups.delete(key);
      }
    });
    return group;
  }

  /**
   * A writable connection past its lease deadline (or while lock events are not received) turns
   * read-only before the message is applied; its group is re-evaluated and the lease read again.
   * Returns true when it turned read-only.
   */
  private enforceLease(
    context: ConnectionContext,
    connection: Connection<ConnectionContext>,
  ): boolean {
    if (accessReadOnly(connection) || !isSourceDoc(context.docKind)) return false;
    if (this.subscribed && this.now() < (context.lockDeadline ?? 0)) return false;
    setAccessMode(connection, true);
    const group = this.groups.get(lockKey(lockScopeOf(context.owner), context.docId));
    if (group) {
      this.apply(group);
      void this.refresh(group);
    }
    return true;
  }

  private handleEvent(event: LockEvent): void {
    const group = this.groups.get(lockKey(event.projectId, event.objectId));
    if (!group) return;
    group.version += 1;
    group.holder = holderAfter(event);
    // Events carry no lease: a new holder writes once its lease has been read.
    group.deadline = 0;
    this.apply(group);
    if (group.holder !== null) void this.refresh(group);
  }

  /** Reads the lease and applies it unless an event arrived meanwhile (the event is newer). */
  private async refresh(group: Group): Promise<void> {
    if (!this.subscribed) {
      this.apply(group);
      return;
    }
    const version = group.version;
    const startedAt = this.now();
    let lease: LockLease | null;
    try {
      lease = await this.options.registry.lease(group.scopeId, group.objectId);
    } catch (error) {
      this.log({
        level: "warn",
        message: "Reading the lock failed, switching to read-only until it can be read",
        scopeId: group.scopeId,
        docId: group.objectId,
        error: errorMessage(error),
      });
      if (group.version !== version) return;
      group.holder = null;
      group.deadline = 0;
      this.apply(group);
      this.retryLater(group);
      return;
    }
    if (group.version !== version) return;
    group.holder = lease?.holder ?? null;
    group.deadline = lease === null ? 0 : startedAt + Math.min(lease.ttlMs, this.maxGrantMs);
    this.apply(group);
  }

  private reseed(): void {
    for (const group of this.groups.values()) void this.refresh(group);
  }

  /** Subscribes again after a reconnection, then reads every tracked lock again. */
  private async resubscribe(): Promise<void> {
    if (this.unsubscribe === null) return;
    const epoch = this.epoch;
    try {
      // Idempotent; resolves once Redis confirms, so no event after the reads below is missed.
      await this.options.subscriber.subscribe(this.channel);
    } catch (error) {
      this.log({
        level: "warn",
        message: "Subscribing to lock events failed, source documents stay read-only",
        error: errorMessage(error),
      });
      return;
    }
    if (epoch !== this.epoch || this.unsubscribe === null) return;
    this.subscribed = true;
    this.reseed();
  }

  /** The subscriber is gone: events may be lost, so every cached grant is dropped. */
  private failClosed(): void {
    this.epoch += 1;
    if (this.subscribed) {
      this.log({
        level: "warn",
        message: "Lock events subscriber disconnected, source documents are read-only",
      });
    }
    this.subscribed = false;
    for (const group of this.groups.values()) {
      group.version += 1;
      group.holder = null;
      group.deadline = 0;
      this.apply(group);
    }
  }

  /**
   * Sets every member's mode from the group's lease and plans the next lease read: while a member
   * writes, or while the holder is here but its lease is over (it may have been renewed since).
   * A writer keeps its grant until the deadline; a read-only member needs `minRefreshMs` of it.
   */
  private apply(group: Group): void {
    const remaining = group.deadline - this.now();
    let writing = false;
    let holderHere = false;
    for (const { connection, context } of group.members) {
      const holds = this.subscribed && isWritable(context, group.holder);
      const live = accessReadOnly(connection) ? remaining >= this.minRefreshMs : remaining > 0;
      const writable = holds && live;
      holderHere ||= holds;
      if (writable) {
        context.lockDeadline = group.deadline;
        writing = true;
      }
      setAccessMode(connection, !writable);
    }
    this.cancelTimer(group);
    if (writing) this.planRefresh(group);
    else if (holderHere) this.retryLater(group);
  }

  /**
   * While a member writes, the lease is read again halfway to the deadline, or at the deadline
   * once that is closer than `minRefreshMs`; at the deadline the holder first turns read-only.
   */
  private planRefresh(group: Group): void {
    const remaining = Math.max(0, group.deadline - this.now());
    const delay = remaining / 2 >= this.minRefreshMs ? remaining / 2 : remaining;
    group.timer = setTimeout(() => {
      group.timer = null;
      this.apply(group);
      void this.refresh(group);
    }, delay);
    group.timer.unref();
  }

  private retryLater(group: Group): void {
    this.cancelTimer(group);
    group.timer = setTimeout(() => {
      group.timer = null;
      void this.refresh(group);
    }, this.minRefreshMs);
    group.timer.unref();
  }

  private cancelTimer(group: Group): void {
    if (group.timer === null) return;
    clearTimeout(group.timer);
    group.timer = null;
  }
}
