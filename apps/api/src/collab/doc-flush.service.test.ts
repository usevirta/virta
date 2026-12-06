import { EventEmitter } from "node:events";
import { docFlushKeys, parseDocFlushRequest } from "@virta/schema/doc-flush";
import { describe, expect, it } from "vitest";
import { DocFlushError, DocFlushService } from "./doc-flush.service";
import type { Config } from "../config/config";
import type { Redis } from "ioredis";

const DOC_ID = "0b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const A = "1a1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const B = "2b1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const DEAD = "3c1c2d3e-4f50-4617-8a9b-0c1d2e3f4a5b";
const PREFIX = "unit:";
const keys = docFlushKeys(PREFIX);
const TIMEOUT_MS = 200;

type Status = "flushed" | "not_loaded" | "failed";

/** In-memory Redis: holder sets, liveness keys, and pub/sub between the service and fake holders. */
class FakeRedis {
  readonly sets = new Map<string, Set<string>>();
  readonly values = new Map<string, string>();
  readonly subscriber = new EventEmitter() as EventEmitter & {
    subscribe(channel: string): Promise<void>;
    quit(): Promise<void>;
    disconnect(): void;
  };
  /** Called for every published request with its id; answers through `reply`. */
  onRequest: (requestId: string) => void = () => undefined;
  subscribeDelayMs = 0;
  failing = false;

  constructor() {
    this.subscriber.subscribe = () =>
      new Promise((resolve) => setTimeout(resolve, this.subscribeDelayMs));
    this.subscriber.quit = () => Promise.resolve();
    this.subscriber.disconnect = () => undefined;
  }

  duplicate() {
    return this.subscriber;
  }
  /** Indexes `instanceId` as a holder; `entry` and `alive` set its holder entry and liveness key. */
  holder(instanceId: string, { alive = true, entry = true } = {}) {
    this.sets.set(
      keys.holders(DOC_ID),
      (this.sets.get(keys.holders(DOC_ID)) ?? new Set()).add(instanceId),
    );
    if (entry) this.values.set(keys.holder(DOC_ID, instanceId), "1");
    if (alive) this.values.set(keys.instance(instanceId), "1");
  }
  reply(requestId: string, instanceId: string, status: Status) {
    this.subscriber.emit(
      "message",
      keys.replies,
      JSON.stringify({ requestId, instanceId, status }),
    );
  }
  smembers(key: string) {
    if (this.failing) return Promise.reject(new Error("connection lost"));
    return Promise.resolve([...(this.sets.get(key) ?? [])]);
  }
  mget(...names: string[]) {
    return Promise.resolve(names.map((name) => this.values.get(name) ?? null));
  }
  srem(key: string, ...members: string[]) {
    for (const member of members) this.sets.get(key)?.delete(member);
    return Promise.resolve(members.length);
  }
  publish(channel: string, message: string) {
    const request = parseDocFlushRequest(message);
    if (channel === keys.requests && request)
      setTimeout(() => this.onRequest(request.requestId), 1);
    return Promise.resolve(1);
  }
}

function create() {
  const redis = new FakeRedis();
  const config = { REDIS_KEY_PREFIX: PREFIX, COLLAB_FLUSH_TIMEOUT_MS: TIMEOUT_MS } as Config;
  const service = new DocFlushService(redis as unknown as Redis, config);
  return { redis, service };
}

describe("DocFlushService", () => {
  it("resolves at once when no instance holds the document", async () => {
    const { service } = create();
    await expect(service.flush(DOC_ID)).resolves.toBeUndefined();
  });

  it("waits for a reply from every live holder", async () => {
    const { redis, service } = create();
    redis.holder(A);
    redis.holder(B);
    redis.onRequest = (requestId) => {
      redis.reply(requestId, A, "flushed");
      setTimeout(() => redis.reply(requestId, B, "not_loaded"), 20);
    };
    await expect(service.flush(DOC_ID)).resolves.toBeUndefined();
  });

  it("counts a reply delivered twice once", async () => {
    const { redis, service } = create();
    redis.holder(A);
    redis.holder(B);
    redis.onRequest = (requestId) => {
      redis.reply(requestId, A, "flushed");
      redis.reply(requestId, A, "flushed");
    };
    await expect(service.flush(DOC_ID)).rejects.toThrow(DocFlushError);
  });

  it("ignores replies from instances that are not holders", async () => {
    const { redis, service } = create();
    redis.holder(A);
    redis.onRequest = (requestId) => {
      redis.reply(requestId, B, "flushed");
    };
    await expect(service.flush(DOC_ID)).rejects.toThrow(/did not confirm/);
  });

  it("fails when a live holder does not answer, e.g. after losing its subscription", async () => {
    const { redis, service } = create();
    redis.holder(A);
    const started = Date.now();
    await expect(service.flush(DOC_ID)).rejects.toThrow(/did not confirm within 200 ms/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(TIMEOUT_MS - 5);
  });

  it("fails when a holder reports a failed write", async () => {
    const { redis, service } = create();
    redis.holder(A);
    redis.onRequest = (requestId) => {
      redis.reply(requestId, A, "failed");
    };
    await expect(service.flush(DOC_ID)).rejects.toThrow(/failed to persist/);
  });

  it("fails when a holder entry remains but its instance is no longer alive", async () => {
    const { redis, service } = create();
    redis.holder(DEAD, { alive: false });
    redis.holder(A);
    redis.onRequest = (requestId) => {
      redis.reply(requestId, A, "flushed");
    };
    await expect(service.flush(DOC_ID)).rejects.toThrow(/no longer alive/);
  });

  it("skips and removes index members whose holder entry expired", async () => {
    const { redis, service } = create();
    redis.holder(DEAD, { alive: false, entry: false });
    redis.holder(A);
    redis.onRequest = (requestId) => {
      redis.reply(requestId, A, "flushed");
    };
    await expect(service.flush(DOC_ID)).resolves.toBeUndefined();
    expect([...(redis.sets.get(keys.holders(DOC_ID)) ?? [])]).toEqual([A]);
  });

  it("applies one deadline to subscribing, reading the holders and the replies", async () => {
    const { redis, service } = create();
    redis.holder(A);
    redis.subscribeDelayMs = 150;
    // The reply would come in time on its own, but not after the slow subscribe.
    redis.onRequest = (requestId) => {
      setTimeout(() => redis.reply(requestId, A, "flushed"), 100);
    };
    const started = Date.now();
    await expect(service.flush(DOC_ID)).rejects.toThrow(/did not confirm/);
    expect(Date.now() - started).toBeLessThan(TIMEOUT_MS + 50);
  });

  it("fails when Redis cannot tell who holds the document", async () => {
    const { redis, service } = create();
    redis.failing = true;
    await expect(service.flush(DOC_ID)).rejects.toThrow(/Redis failed: connection lost/);
  });
});
