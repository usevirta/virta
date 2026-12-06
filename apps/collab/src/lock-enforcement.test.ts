import { EventEmitter } from "node:events";
import { LOCK_EVENTS_CHANNEL, type LockEvent, type LockHolder } from "@virta/schema/locks";
import { describe, expect, it } from "vitest";
import {
  holderAfter,
  holdsLock,
  isWritable,
  LockEnforcement,
  lockScopeOf,
} from "./lock-enforcement";
import type { ConnectionContext } from "./auth";
import type { Connection, ConnectionConfiguration } from "@hocuspocus/server";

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
  subscribe(): Promise<unknown> {
    return Promise.resolve(1);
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

async function setup(get: () => Promise<LockHolder | null>) {
  const subscriber = new FakeSubscriber();
  const logs: unknown[] = [];
  const locks = new LockEnforcement({
    registry: { get },
    subscriber,
    log: (entry) => logs.push(entry),
  });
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

  return { subscriber, locks, logs, connect };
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
});
