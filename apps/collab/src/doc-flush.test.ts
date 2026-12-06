import { EventEmitter } from "node:events";
import { documentName } from "@virta/schema";
import { docFlushKeys } from "@virta/schema/doc-flush";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocHolders, startDocFlushResponder, type DocFlushRedis } from "./doc-flush";
import type { LogEntry } from "./persistence";

const REQUEST_ID = "6f9619ff-8b86-4011-b42d-00c04fc96401";
const INSTANCE_ID = "2b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const DOC_ID = "0b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const OTHER_DOC_ID = "1b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const keys = docFlushKeys("test:");

class FakeSubscriber extends EventEmitter {
  readonly channels = new Set<string>();
  subscribe(channel: string) {
    this.channels.add(channel);
    return Promise.resolve();
  }
  unsubscribe(channel: string) {
    this.channels.delete(channel);
    return Promise.resolve();
  }
  deliver(channel: string, message: string) {
    this.emit("message", channel, message);
  }
}

/** In-memory Redis with the commands the collab side uses; `down` makes every command fail. */
class FakeRedis implements DocFlushRedis {
  readonly values = new Map<string, string>();
  readonly sets = new Map<string, Set<string>>();
  readonly published: [string, unknown][] = [];
  down = false;
  /** Commands stay pending forever, never resolving nor rejecting. */
  stalled = false;
  #run<T>(result: () => T): Promise<T> {
    if (this.stalled) return new Promise<T>(() => undefined);
    return this.down ? Promise.reject(new Error("redis down")) : Promise.resolve(result());
  }
  publish(channel: string, message: string) {
    return this.#run(() => this.published.push([channel, JSON.parse(message)]));
  }
  set(key: string, value: string) {
    return this.#run(() => this.values.set(key, value));
  }
  sadd(key: string, member: string) {
    return this.#run(() => this.sets.set(key, (this.sets.get(key) ?? new Set()).add(member)));
  }
  srem(key: string, member: string) {
    return this.#run(() => this.sets.get(key)?.delete(member));
  }
  pexpire() {
    return this.#run(() => 1);
  }
  del(key: string) {
    return this.#run(() => this.values.delete(key));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function startResponder(flush: (docId: string) => Promise<boolean>) {
  const subscriber = new FakeSubscriber();
  const redis = new FakeRedis();
  const logs: LogEntry[] = [];
  const stop = await startDocFlushResponder({
    subscriber,
    publisher: redis,
    keys,
    instanceId: INSTANCE_ID,
    flush,
    log: (entry) => logs.push(entry),
  });
  const request = (docId = DOC_ID) => {
    subscriber.deliver(keys.requests, JSON.stringify({ requestId: REQUEST_ID, docId }));
  };
  const replies = () => redis.published.map(([channel, reply]) => ({ channel, reply }));
  return { subscriber, redis, logs, stop, request, replies };
}

describe("doc flush responder", () => {
  it("flushes the requested document and answers with its instance id", async () => {
    const flush = vi.fn((docId: string) => Promise.resolve(docId === DOC_ID));
    const { request, replies } = await startResponder(flush);
    request();
    request(OTHER_DOC_ID);
    await settle();
    expect(flush).toHaveBeenCalledWith(DOC_ID);
    expect(replies()).toEqual([
      {
        channel: keys.replies,
        reply: { requestId: REQUEST_ID, instanceId: INSTANCE_ID, status: "flushed" },
      },
      {
        channel: keys.replies,
        reply: { requestId: REQUEST_ID, instanceId: INSTANCE_ID, status: "not_loaded" },
      },
    ]);
  });

  it("answers failed and logs when the flush throws", async () => {
    const { replies, logs, request } = await startResponder(() =>
      Promise.reject(new Error("db down")),
    );
    request();
    await settle();
    expect(replies().map(({ reply }) => reply)).toEqual([
      { requestId: REQUEST_ID, instanceId: INSTANCE_ID, status: "failed" },
    ]);
    expect(logs).toMatchObject([{ level: "error", docId: DOC_ID, error: "db down" }]);
  });

  it("ignores malformed requests and other channels, and unsubscribes on stop", async () => {
    const flush = vi.fn(() => Promise.resolve(true));
    const { subscriber, replies, stop } = await startResponder(flush);
    subscriber.deliver(keys.requests, "{nope");
    subscriber.deliver(keys.requests, JSON.stringify({ docId: DOC_ID }));
    // Another deployment's channel on the same Redis server.
    subscriber.deliver(
      docFlushKeys("other:").requests,
      JSON.stringify({ requestId: REQUEST_ID, docId: DOC_ID }),
    );
    await settle();
    expect(flush).not.toHaveBeenCalled();
    expect(replies()).toEqual([]);

    expect(subscriber.channels.has(keys.requests)).toBe(true);
    await stop();
    expect(subscriber.channels.has(keys.requests)).toBe(false);
    expect(subscriber.listenerCount("message")).toBe(0);
  });
});

describe("doc holders", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const create = (loaded: string[] = []) => {
    const redis = new FakeRedis();
    const onLost = vi.fn();
    const logs: LogEntry[] = [];
    const holders = new DocHolders({
      redis,
      keys,
      instanceId: INSTANCE_ID,
      heldDocs: () => loaded,
      heartbeatMs: 100,
      ttlMs: 1000,
      holderTtlMs: 5000,
      failClosedAfterMs: 500,
      onLost,
      log: (entry) => logs.push(entry),
    });
    const holdersOf = (docId: string) => [...(redis.sets.get(keys.holders(docId)) ?? [])];
    const entryOf = (docId: string) => redis.values.get(keys.holder(docId, INSTANCE_ID));
    const hooks = holders.extension as Required<
      Pick<typeof holders.extension, "onConnect" | "onLoadDocument" | "afterUnloadDocument">
    >;
    const connect = () =>
      hooks.onConnect({} as Parameters<NonNullable<DocHolders["extension"]["onConnect"]>>[0]);
    return { redis, onLost, logs, holders, holdersOf, entryOf, hooks, connect };
  };

  const loadPayload = (docId: string) =>
    ({ documentName: documentName(docId) }) as Parameters<
      NonNullable<DocHolders["extension"]["onLoadDocument"]>
    >[0];
  const unloadPayload = (docId: string, stillLoaded: boolean) =>
    ({
      documentName: documentName(docId),
      instance: { documents: new Map(stillLoaded ? [[documentName(docId), {}]] : []) },
    }) as unknown as Parameters<NonNullable<DocHolders["extension"]["afterUnloadDocument"]>>[0];

  it("registers a document before it loads and releases it after unload", async () => {
    const { hooks, holdersOf, entryOf } = create();
    await hooks.onLoadDocument(loadPayload(DOC_ID));
    expect(holdersOf(DOC_ID)).toEqual([INSTANCE_ID]);
    expect(entryOf(DOC_ID)).toBe("1");

    // Loaded again before the old instance's unload hook ran: still held.
    await hooks.afterUnloadDocument(unloadPayload(DOC_ID, true));
    expect(holdersOf(DOC_ID)).toEqual([INSTANCE_ID]);
    expect(entryOf(DOC_ID)).toBe("1");
    await hooks.afterUnloadDocument(unloadPayload(DOC_ID, false));
    expect(holdersOf(DOC_ID)).toEqual([]);
    expect(entryOf(DOC_ID)).toBeUndefined();
  });

  it("refuses to load a document whose holder cannot be recorded", async () => {
    const { hooks, redis } = create();
    redis.down = true;
    await expect(hooks.onLoadDocument(loadPayload(DOC_ID))).rejects.toThrow("redis down");
  });

  it("keeps the instance alive and re-registers loaded documents on every heartbeat", async () => {
    vi.useFakeTimers();
    const { holders, redis, holdersOf } = create([DOC_ID, OTHER_DOC_ID]);
    await holders.start();
    expect(redis.values.get(keys.instance(INSTANCE_ID))).toBe("1");
    redis.sets.clear();
    await vi.advanceTimersByTimeAsync(100);
    expect(holdersOf(DOC_ID)).toEqual([INSTANCE_ID]);
    expect(holdersOf(OTHER_DOC_ID)).toEqual([INSTANCE_ID]);

    await holders.stop();
    expect(redis.values.has(keys.instance(INSTANCE_ID))).toBe(false);
  });

  it("closes connections once, before the liveness key expires, when Redis stays unreachable", async () => {
    vi.useFakeTimers();
    const { holders, redis, onLost } = create([DOC_ID]);
    await holders.start();
    redis.down = true;
    await vi.advanceTimersByTimeAsync(400);
    expect(onLost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(onLost).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onLost).toHaveBeenCalledTimes(1);

    // Back, then lost again: a new outage closes again.
    redis.down = false;
    await vi.advanceTimersByTimeAsync(100);
    redis.down = true;
    await vi.advanceTimersByTimeAsync(700);
    expect(onLost).toHaveBeenCalledTimes(2);
    await holders.stop().catch(() => undefined);
  });

  it("fails closed on time when Redis commands hang without ever rejecting", async () => {
    vi.useFakeTimers();
    const { holders, redis, onLost, connect } = create([DOC_ID]);
    await holders.start();
    await expect(connect()).resolves.toBeUndefined();
    redis.stalled = true;
    await vi.advanceTimersByTimeAsync(400);
    expect(onLost).not.toHaveBeenCalled();
    // Well before the 1000 ms liveness TTL, whatever the pending commands do.
    await vi.advanceTimersByTimeAsync(200);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(holders.lost).toBe(true);
    await expect(connect()).rejects.toThrow(/refusing connections/);

    // Renewals succeed again: connections are accepted again.
    redis.stalled = false;
    await vi.advanceTimersByTimeAsync(200);
    expect(holders.lost).toBe(false);
    await expect(connect()).resolves.toBeUndefined();
    await holders.stop();
  });
});
