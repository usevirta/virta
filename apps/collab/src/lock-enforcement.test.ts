import { EventEmitter } from "node:events";
import { LOCK_EVENTS_CHANNEL, type LockEvent, type LockHolder } from "@virta/schema/locks";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  holderAfter,
  holdsLock,
  isWritable,
  LockEnforcement,
  lockScopeOf,
} from "./lock-enforcement";
import type { ConnectionContext } from "./auth";
import type { Connection, ConnectionConfiguration } from "@hocuspocus/server";
import type { LockLease } from "@virta/schema/lock-registry";

const projectId = "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";
const pageId = "1c1f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f51";
const alice = "2d2f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f52";
const bob = "3e3f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f53";

const holder = (actorId: string, actorKind: LockHolder["actorKind"] = "user"): LockHolder => ({
  actorId,
  actorKind,
  actorName: actorId === alice ? "Alice" : "Bob",
  since: new Date(0).toISOString(),
});

const context = (overrides: Partial<ConnectionContext> = {}): ConnectionContext => ({
  actor: { kind: "user", userId: alice },
  docId: pageId,
  docKind: "page",
  owner: { kind: "project", projectId },
  role: "editor",
  canWrite: true,
  sessionId: null,
  ...overrides,
});

describe("mode decision", () => {
  const cases: [string, Partial<ConnectionContext>, LockHolder | null, boolean][] = [
    ["holder with edit rights writes", {}, holder(alice), true],
    ["non-holder is read-only", {}, holder(bob), false],
    ["nobody holds: read-only", {}, null, false],
    ["holder without edit rights is read-only", { canWrite: false }, holder(alice), false],
    ["component sources follow the lock", { docKind: "component" }, holder(alice), true],
    ["project document ignores locks", { docKind: "project" }, null, true],
    ["project document ignores other holders", { docKind: "project" }, holder(bob), true],
    [
      "project document still needs edit rights",
      { docKind: "project", canWrite: false },
      null,
      false,
    ],
    ["service never holds a source lock", { actor: { kind: "service" } }, holder(alice), false],
    [
      "service writes non-source documents",
      { actor: { kind: "service" }, docKind: "project" },
      null,
      true,
    ],
    ["an agent with the same id is not the user", {}, holder(alice, "agent"), false],
  ];

  it.each(cases)("%s", (_label, overrides, lockHolder, expected) => {
    expect(isWritable(context(overrides), lockHolder)).toBe(expected);
  });

  it("matches the holder by actor id and kind", () => {
    expect(holdsLock({ kind: "user", userId: alice }, holder(alice))).toBe(true);
    expect(holdsLock({ kind: "user", userId: bob }, holder(alice))).toBe(false);
    expect(holdsLock({ kind: "user", userId: alice }, null)).toBe(false);
  });

  it("matches an agent session by its session id, never by its user", () => {
    const agent = { kind: "agent", userId: alice, agentSessionId: bob } as const;
    expect(holdsLock(agent, holder(bob, "agent"))).toBe(true);
    expect(holdsLock(agent, holder(alice, "agent"))).toBe(false);
    expect(holdsLock(agent, holder(alice))).toBe(false);
    expect(holdsLock({ kind: "user", userId: bob }, holder(bob, "agent"))).toBe(false);
  });

  it("scopes locks by the root owner", () => {
    expect(lockScopeOf({ kind: "project", projectId })).toBe(projectId);
    expect(lockScopeOf({ kind: "library", libraryId: bob })).toBe(bob);
  });

  it("derives the holder from an event", () => {
    const base = { projectId, objectId: pageId, by: null, at: 0 };
    expect(holderAfter({ ...base, type: "acquired", holder: holder(bob) })).toEqual(holder(bob));
    for (const type of ["released", "force_released"] as const) {
      expect(holderAfter({ ...base, type, holder: holder(bob) })).toBeNull();
    }
    expect(holderAfter({ ...base, type: "expired", holder: null })).toBeNull();
  });
});

class FakeSubscriber extends EventEmitter {
  /** When set, the next subscribe confirms only once this resolves. */
  confirmation: Promise<unknown> | null = null;
  subscribe(): Promise<unknown> {
    return this.confirmation ?? Promise.resolve(1);
  }
  unsubscribe(): Promise<unknown> {
    return Promise.resolve(0);
  }
  publish(event: LockEvent): void {
    this.emit("message", LOCK_EVENTS_CHANNEL, JSON.stringify(event));
  }
}

class FakeConnection {
  readonly sent: unknown[] = [];
  private readonly closeCallbacks: (() => void)[] = [];
  constructor(public readOnly: boolean) {}
  sendStateless(payload: string): void {
    this.sent.push(JSON.parse(payload));
  }
  onClose(callback: () => void): this {
    this.closeCallbacks.push(callback);
    return this;
  }
  close(): void {
    for (const callback of this.closeCallbacks) callback();
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const LEASE_MS = 60_000;
const started: LockEnforcement[] = [];

afterEach(async () => {
  for (const locks of started.splice(0)) await locks.stop();
  vi.useRealTimers();
});

const flush = () => new Promise((r) => setImmediate(r));

/** `get` answers the holder with a fresh lease, unless `lease` answers the whole lease. */
async function setup(
  get: () => Promise<LockHolder | null>,
  options: {
    lease?: () => Promise<LockLease | null>;
    now?: () => number;
    maxGrantMs?: number;
  } = {},
) {
  const subscriber = new FakeSubscriber();
  const logs: unknown[] = [];
  const lease =
    options.lease ??
    (async () => {
      const current = await get();
      return current === null ? null : { holder: current, ttlMs: LEASE_MS };
    });
  const locks = new LockEnforcement({
    registry: { lease },
    subscriber,
    log: (entry) => logs.push(entry),
    minRefreshMs: 100,
    ...(options.now ? { now: options.now } : {}),
    ...(options.maxGrantMs ? { maxGrantMs: options.maxGrantMs } : {}),
  });
  started.push(locks);
  await locks.start();

  async function connect(ctx: ConnectionContext) {
    const config: ConnectionConfiguration = { readOnly: !ctx.canWrite, isAuthenticated: false };
    await locks.authorize(ctx, config);
    const connection = new FakeConnection(config.readOnly);
    await locks.extension.connected?.({
      context: ctx,
      connection: connection as unknown as Connection<ConnectionContext>,
    } as Parameters<NonNullable<typeof locks.extension.connected>>[0]);
    return connection;
  }

  /** What Hocuspocus runs right before it checks `readOnly` for a sync message. */
  async function sync(ctx: ConnectionContext, connection: FakeConnection) {
    await locks.extension.beforeSync?.({
      context: ctx,
      connection: connection as unknown as Connection<ConnectionContext>,
    } as Parameters<NonNullable<typeof locks.extension.beforeSync>>[0]);
  }

  return { subscriber, locks, logs, connect, sync };
}

const event = (type: LockEvent["type"], lockHolder: LockHolder | null): LockEvent => ({
  type,
  projectId,
  objectId: pageId,
  holder: lockHolder,
  by: null,
  at: 0,
});

describe("LockEnforcement", () => {
  it("seeds the mode from the registry and switches it on events", async () => {
    let current: LockHolder | null = holder(alice);
    const { subscriber, connect } = await setup(() => Promise.resolve(current));
    const a = await connect(context());
    const b = await connect(context({ actor: { kind: "user", userId: bob } }));
    expect([a.readOnly, b.readOnly]).toEqual([false, true]);

    current = null;
    subscriber.publish(event("released", holder(alice)));
    expect([a.readOnly, b.readOnly]).toEqual([true, true]);
    current = holder(bob);
    subscriber.publish(event("acquired", holder(bob)));
    // The new holder writes once its lease has been read.
    expect([a.readOnly, b.readOnly]).toEqual([true, true]);
    await flush();
    expect([a.readOnly, b.readOnly]).toEqual([true, false]);
    expect(a.sent).toEqual([{ type: "access", readOnly: true }]);
    expect(b.sent).toEqual([{ type: "access", readOnly: false }]);

    current = null;
    subscriber.publish(event("expired", null));
    expect(b.readOnly).toBe(true);
  });

  it("never grants writes to project documents through locks, nor revokes them", async () => {
    const { subscriber, connect, locks } = await setup(() => Promise.resolve(null));
    const project = await connect(context({ docKind: "project" }));
    expect(project.readOnly).toBe(false);
    subscriber.publish(event("acquired", holder(bob)));
    expect(project.readOnly).toBe(false);
    expect(project.sent).toEqual([]);
    expect(locks.trackedCount()).toBe(0);
  });

  it("keeps a newer event over a registry read that started before it", async () => {
    const reads: ReturnType<typeof deferred<LockHolder | null>>[] = [];
    const { subscriber, locks } = await setup(() => {
      const read = deferred<LockHolder | null>();
      reads.push(read);
      return read.promise;
    });
    const ctx = context();
    const config: ConnectionConfiguration = { readOnly: false, isAuthenticated: false };
    const authorized = locks.authorize(ctx, config);
    reads[0]?.resolve(null);
    await authorized;
    expect(config.readOnly).toBe(true);

    const connection = new FakeConnection(config.readOnly);
    const connected = locks.extension.connected?.({
      context: ctx,
      connection: connection as unknown as Connection<ConnectionContext>,
    } as Parameters<NonNullable<typeof locks.extension.connected>>[0]);
    subscriber.publish(event("acquired", holder(alice)));
    expect(connection.readOnly).toBe(true);
    // The event triggers a read of the new lease, which grants the write.
    reads[2]?.resolve(holder(alice));
    await flush();
    expect(connection.readOnly).toBe(false);
    // The refresh read was issued before the event: its stale answer is discarded.
    reads[1]?.resolve(null);
    await connected;
    expect(connection.readOnly).toBe(false);
  });

  it("reads every tracked lock again after the subscriber reconnects", async () => {
    let current: LockHolder | null = null;
    const { subscriber, connect } = await setup(() => Promise.resolve(current));
    const a = await connect(context());
    expect(a.readOnly).toBe(true);
    // The acquire event was published while the subscriber was down.
    current = holder(alice);
    subscriber.emit("ready");
    await new Promise((r) => setImmediate(r));
    expect(a.readOnly).toBe(false);
  });

  it("opens read-only when the registry cannot be read", async () => {
    const { connect, logs } = await setup(() => Promise.reject(new Error("redis down")));
    const a = await connect(context());
    expect(a.readOnly).toBe(true);
    expect(logs).toHaveLength(2);
  });

  it("switches live connections to read-only when a reseed cannot read the lock", async () => {
    let failing = false;
    const { subscriber, connect, logs } = await setup(() =>
      failing ? Promise.reject(new Error("redis down")) : Promise.resolve(holder(alice)),
    );
    const a = await connect(context());
    expect(a.readOnly).toBe(false);

    failing = true;
    subscriber.emit("ready");
    await new Promise((r) => setImmediate(r));
    expect(a.readOnly).toBe(true);
    expect(a.sent).toEqual([{ type: "access", readOnly: true }]);
    expect(logs).toContainEqual(
      expect.objectContaining({ level: "warn", scopeId: projectId, docId: pageId }),
    );

    failing = false;
    subscriber.emit("ready");
    await new Promise((r) => setImmediate(r));
    expect(a.readOnly).toBe(false);
    expect(a.sent).toEqual([
      { type: "access", readOnly: true },
      { type: "access", readOnly: false },
    ]);
  });

  it("forgets closed connections and stops on demand", async () => {
    const { subscriber, connect, locks } = await setup(() => Promise.resolve(null));
    const a = await connect(context());
    expect(locks.trackedCount()).toBe(1);
    a.close();
    expect(locks.trackedCount()).toBe(0);
    subscriber.publish(event("acquired", holder(alice)));
    expect(a.readOnly).toBe(true);

    const b = await connect(context());
    await locks.stop();
    expect(subscriber.listenerCount("message")).toBe(0);
    expect(subscriber.listenerCount("ready")).toBe(0);
    subscriber.publish(event("acquired", holder(alice)));
    expect(b.readOnly).toBe(true);
  });

  it("rejects a write after the lease ends even before any expiry event", async () => {
    let clock = 0;
    const { connect, sync } = await setup(() => Promise.resolve(null), {
      // Acquired at 0 with a 1 s TTL, never renewed.
      lease: () =>
        Promise.resolve(clock < 1000 ? { holder: holder(alice), ttlMs: 1000 - clock } : null),
      now: () => clock,
    });
    const ctx = context();
    const a = await connect(ctx);
    expect(a.readOnly).toBe(false);

    clock = 999;
    await sync(ctx, a);
    expect(a.readOnly).toBe(false);
    // The lease ran out; the sweeper's event has not arrived and no timer has fired yet.
    clock = 1000;
    await sync(ctx, a);
    expect(a.readOnly).toBe(true);
    expect(a.sent).toEqual([{ type: "access", readOnly: true }]);
  });

  it("refuses a write applied after the deadline even when the hooks ran before it", async () => {
    let clock = 0;
    const { connect, sync } = await setup(() => Promise.resolve(null), {
      lease: () =>
        Promise.resolve(clock < 1000 ? { holder: holder(alice), ttlMs: 1000 - clock } : null),
      now: () => clock,
    });
    const ctx = context();
    const a = await connect(ctx);
    clock = 999;
    await sync(ctx, a);
    expect(a.sent).toEqual([]);
    // A busy event loop: the update reaches the apply point once the lease is over, with no
    // timer or later hook in between. The read Hocuspocus makes there refuses it.
    clock = 1000;
    expect(a.readOnly).toBe(true);
    expect(a.sent).toEqual([{ type: "access", readOnly: true }]);
  });

  it("requires maxGrantMs to leave room for a read's round trip", () => {
    const options = {
      registry: { lease: () => Promise.resolve(null) },
      subscriber: new FakeSubscriber(),
    };
    expect(() => new LockEnforcement({ ...options, minRefreshMs: 100, maxGrantMs: 100 })).toThrow(
      /maxGrantMs must be at least twice minRefreshMs/,
    );
    expect(() => new LockEnforcement({ ...options, minRefreshMs: 100, maxGrantMs: 199 })).toThrow();
    expect(
      () => new LockEnforcement({ ...options, minRefreshMs: 100, maxGrantMs: 200 }),
    ).not.toThrow();
  });

  it("keeps a heartbeated holder writable without gaps and stops at the end of the lease", async () => {
    vi.useFakeTimers();
    let expiresAt = Date.now() + 1000;
    let reads = 0;
    const { connect } = await setup(() => Promise.resolve(null), {
      lease: () => {
        reads += 1;
        const ttlMs = expiresAt - Date.now();
        return Promise.resolve(ttlMs > 0 ? { holder: holder(alice), ttlMs } : null);
      },
      now: () => Date.now(),
    });
    const a = await connect(context());
    expect(a.readOnly).toBe(false);

    // Heartbeats renew the lock (no event) every 400 ms for a while.
    for (let beat = 0; beat < 5; beat += 1) {
      await vi.advanceTimersByTimeAsync(400);
      expiresAt = Date.now() + 1000;
    }
    expect(a.readOnly).toBe(false);
    expect(a.sent).toEqual([]);

    // Heartbeats stop: the holder turns read-only when the lease ends, without an event.
    await vi.advanceTimersByTimeAsync(999);
    expect(a.readOnly).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(a.readOnly).toBe(true);
    expect(a.sent).toEqual([{ type: "access", readOnly: true }]);
    // No reads once nobody here can write.
    const after = reads;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBe(after);
  });

  it("drops every grant when the subscriber disconnects until it has subscribed again", async () => {
    const { subscriber, connect, sync, locks } = await setup(() => Promise.resolve(holder(alice)));
    const ctx = context();
    const a = await connect(ctx);
    expect(a.readOnly).toBe(false);

    subscriber.emit("close");
    expect(a.readOnly).toBe(true);
    expect(a.sent).toEqual([{ type: "access", readOnly: true }]);
    // Neither a re-read nor a new connection grants writes while events may be lost.
    await locks.reapply(ctx);
    await sync(ctx, a);
    const b = await connect(context());
    expect([a.readOnly, b.readOnly]).toEqual([true, true]);

    // Reconnected, but the subscription is not confirmed yet.
    const confirmed = deferred<unknown>();
    subscriber.confirmation = confirmed.promise;
    subscriber.emit("ready");
    await flush();
    expect(a.readOnly).toBe(true);

    confirmed.resolve(1);
    await flush();
    expect([a.readOnly, b.readOnly]).toEqual([false, false]);
  });

  it("accepts writes only after a lease read made once the connection is tracked", async () => {
    let current: LockHolder | null = holder(alice);
    const { subscriber, locks, sync } = await setup(() => Promise.resolve(current));
    const ctx = context();
    const config: ConnectionConfiguration = { readOnly: true, isAuthenticated: false };
    await locks.authorize(ctx, config);
    expect(config.readOnly).toBe(false);

    // Released while the document loads: nothing tracks the connection yet, the event is unseen.
    current = null;
    subscriber.publish(event("released", holder(alice)));
    const connection = new FakeConnection(config.readOnly);
    // A message queued during authentication, processed before `connected`.
    await sync(ctx, connection);
    expect(connection.readOnly).toBe(true);
    expect(locks.trackedCount()).toBe(1);
  });

  it("stops a cached grant within maxGrantMs when the change event never arrives", async () => {
    vi.useFakeTimers();
    let current: LockHolder | null = holder(alice);
    const { connect } = await setup(() => Promise.resolve(current), {
      now: () => Date.now(),
      maxGrantMs: 1000,
    });
    const a = await connect(context());
    expect(a.readOnly).toBe(false);

    // Reassigned on another instance; the event is delayed indefinitely.
    current = holder(bob);
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.readOnly).toBe(true);
  });

  it("reads a lease again when it was already over on arrival", async () => {
    vi.useFakeTimers();
    let clock = 0;
    let late = true;
    const { connect } = await setup(() => Promise.resolve(null), {
      lease: () => {
        if (!late) return Promise.resolve({ holder: holder(alice), ttlMs: LEASE_MS });
        // A slow read: 10 ms were left when Redis answered, 50 ms passed on the way back.
        clock += 50;
        return Promise.resolve({ holder: holder(alice), ttlMs: 10 });
      },
      now: () => clock,
    });
    const a = await connect(context());
    expect(a.readOnly).toBe(true);

    // The holder renewed meanwhile (renewals emit no event).
    late = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(a.readOnly).toBe(false);
  });

  it("does not grant the tail of a lease again once its holder turned read-only", async () => {
    vi.useFakeTimers();
    const expiresAt = Date.now() + 1000;
    const { connect } = await setup(() => Promise.resolve(null), {
      // Never renewed. Reads reach Redis 20 ms after they are issued, except in the lease's last
      // 30 ms: the deadline of a slow read ends 20 ms before the lock, and the fast read made
      // there still finds those 20 ms.
      lease: () => {
        const answer = () => {
          const ttlMs = expiresAt - Date.now();
          return ttlMs > 0 ? { holder: holder(alice), ttlMs } : null;
        };
        if (expiresAt - Date.now() <= 30) return Promise.resolve(answer());
        return new Promise((r) => setTimeout(() => r(answer()), 20));
      },
      now: () => Date.now(),
    });
    const connecting = connect(context());
    await vi.advanceTimersByTimeAsync(50);
    const a = await connecting;
    expect(a.readOnly).toBe(false);

    await vi.advanceTimersByTimeAsync(2000);
    expect(a.readOnly).toBe(true);
    expect(a.sent).toEqual([{ type: "access", readOnly: true }]);
  });
});
