import { subscribeLockEvents, type LockSubscriber } from "@virta/schema/lock-registry";
import {
  lockKey,
  type CollabAccessMessage,
  type LockEvent,
  type LockHolder,
} from "@virta/schema/locks";
import { isSourceDoc } from "./subdocs";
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
 * State: seeded with `registry.get` when a connection authenticates and again once it is
 * registered (covering events published in between), then kept current by lock events on a
 * dedicated subscriber connection. After the subscriber reconnects every tracked object is read
 * again, because events published while it was down are lost; a failed read switches the group to
 * read-only (fail closed) until a later read or event restores the correct mode. Expiry events come from the
 * sweeper, so an expired lock stops granting writes within one sweep interval.
 */

/** Lock registry reads needed here (satisfied by `LockRegistry`). */
export type LockReader = {
  get(projectId: string, objectId: string): Promise<LockHolder | null>;
};

/** A dedicated Redis subscriber connection; `ready` fires after every (re)connection (ioredis). */
export interface LockEventSubscriber extends LockSubscriber {
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  on(event: "ready", listener: () => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "ready", listener: () => void): unknown;
}

export type LockEnforcementOptions = {
  registry: LockReader;
  subscriber: LockEventSubscriber;
  /** Lock events channel; override only in tests. */
  channel?: string;
  log?: (entry: LogEntry) => void;
};

type ModeInput = Pick<ConnectionContext, "actor" | "docKind" | "canWrite">;

/** True when `actor` is the lock holder. */
export function holdsLock(actor: Actor, holder: LockHolder | null): boolean {
  return (
    holder !== null &&
    actor.kind === "user" &&
    holder.actorKind === "user" &&
    holder.actorId === actor.userId
  );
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
  if (connection.readOnly === readOnly) return;
  connection.readOnly = readOnly;
  announceAccessMode(connection);
}

/** Tells the client the connection's current write access, changed or not. */
export function announceAccessMode(connection: Connection<ConnectionContext>): void {
  const message: CollabAccessMessage = { type: "access", readOnly: connection.readOnly };
  connection.sendStateless(JSON.stringify(message));
}

type Tracked = { connection: Connection<ConnectionContext>; context: ConnectionContext };

/** Connections of one locked object; `version` counts events, to discard stale reads. */
type Group = { scopeId: string; objectId: string; version: number; members: Set<Tracked> };

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

function defaultLog(entry: LogEntry): void {
  const { level, message, ...rest } = entry;
  process.stderr.write(
    `${JSON.stringify({ level, time: new Date().toISOString(), message, ...rest })}\n`,
  );
}

export class LockEnforcement {
  private readonly groups = new Map<string, Group>();
  private readonly log: (entry: LogEntry) => void;
  private unsubscribe: (() => Promise<void>) | null = null;
  private readonly onReady = () => {
    this.reseed();
  };

  constructor(private readonly options: LockEnforcementOptions) {
    this.log = options.log ?? defaultLog;
  }

  /** Subscribes to lock events; call before accepting connections. */
  async start(): Promise<void> {
    this.options.subscriber.on("ready", this.onReady);
    this.unsubscribe = await subscribeLockEvents(
      this.options.subscriber,
      (event) => {
        this.handleEvent(event);
      },
      this.options.channel,
    );
  }

  async stop(): Promise<void> {
    this.options.subscriber.off("ready", this.onReady);
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    this.groups.clear();
    if (unsubscribe) await unsubscribe();
  }

  /**
   * Sets the initial mode of a just-authenticated connection, before any of its messages is
   * processed. A registry failure fails closed (read-only); the refresh after registration and
   * the next reseed correct it.
   */
  async authorize(context: ConnectionContext, config: ConnectionConfiguration): Promise<void> {
    if (!isSourceDoc(context.docKind)) return;
    let holder: LockHolder | null = null;
    try {
      holder = await this.options.registry.get(lockScopeOf(context.owner), context.docId);
    } catch (error) {
      this.log({
        level: "warn",
        message: "Reading the lock failed, opening read-only",
        docId: context.docId,
        error: errorMessage(error),
      });
    }
    config.readOnly = !isWritable(context, holder);
  }

  /** Hocuspocus extension tracking source subdocument connections. */
  readonly extension: Extension<ConnectionContext> = {
    connected: async ({ context, connection }) => {
      if (!isSourceDoc(context.docKind)) return;
      const group = this.track({ connection, context });
      await this.refresh(group);
    },
  };

  /**
   * Re-applies the lock rule to the connections of a source subdocument after a role change
   * (access-revalidation.ts updates `canWrite` in place): reads the holder again, so a promoted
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

  private track(tracked: Tracked): Group {
    const scopeId = lockScopeOf(tracked.context.owner);
    const objectId = tracked.context.docId;
    const key = lockKey(scopeId, objectId);
    let group = this.groups.get(key);
    if (!group) {
      group = { scopeId, objectId, version: 0, members: new Set() };
      this.groups.set(key, group);
    }
    group.members.add(tracked);
    const owner = group;
    tracked.connection.onClose(() => {
      owner.members.delete(tracked);
      if (owner.members.size === 0 && this.groups.get(key) === owner) this.groups.delete(key);
    });
    return group;
  }

  private handleEvent(event: LockEvent): void {
    const group = this.groups.get(lockKey(event.projectId, event.objectId));
    if (!group) return;
    group.version += 1;
    this.apply(group, holderAfter(event));
  }

  /** Reads the holder and applies it unless an event arrived meanwhile (the event is newer). */
  private async refresh(group: Group): Promise<void> {
    const version = group.version;
    let holder: LockHolder | null;
    try {
      holder = await this.options.registry.get(group.scopeId, group.objectId);
    } catch (error) {
      this.log({
        level: "warn",
        message: "Reading the lock failed, switching to read-only until it can be read",
        scopeId: group.scopeId,
        docId: group.objectId,
        error: errorMessage(error),
      });
      if (group.version === version) this.apply(group, null, true);
      return;
    }
    if (group.version !== version) return;
    this.apply(group, holder);
  }

  private reseed(): void {
    for (const group of this.groups.values()) void this.refresh(group);
  }

  /** `denyAll` forces read-only whatever the holder, when the lock state is unknown. */
  private apply(group: Group, holder: LockHolder | null, denyAll = false): void {
    for (const { connection, context } of group.members) {
      setAccessMode(connection, denyAll || !isWritable(context, holder));
    }
  }
}
