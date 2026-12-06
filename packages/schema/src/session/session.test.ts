import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSession,
  destroySession,
  hashToken,
  peekSession,
  resolveSession,
  revokeSession,
  type SessionRedis,
} from "./index";

const userId = "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";
const lifetime = { ttlSeconds: 60, absoluteTtlSeconds: 120 };

function fakeRedis() {
  const store = new Map<string, string>();
  const ttls: number[] = [];
  const redis: SessionRedis = {
    set: (key, value, _mode, seconds) => {
      store.set(key, value);
      ttls.push(seconds);
      return Promise.resolve("OK");
    },
    getex: (key, _mode, seconds) => {
      ttls.push(seconds);
      return Promise.resolve(store.get(key) ?? null);
    },
    del: (key) => Promise.resolve(store.delete(key) ? 1 : 0),
  };
  const getdel = (key: string) => {
    const value = store.get(key) ?? null;
    store.delete(key);
    return Promise.resolve(value);
  };
  const get = (key: string) => Promise.resolve(store.get(key) ?? null);
  return { store, ttls, redis: { ...redis, getdel, get } };
}

describe("session store", () => {
  afterEach(() => vi.useRealTimers());

  it("stores only the hash of the session id", async () => {
    const { store, redis } = fakeRedis();
    const id = await createSession(redis, userId, lifetime);
    expect([...store.keys()]).toEqual([`session:${hashToken(id)}`]);
  });

  it("slides the ttl on every lookup", async () => {
    const { ttls, redis } = fakeRedis();
    const id = await createSession(redis, userId, lifetime);
    expect(await resolveSession(redis, id, lifetime)).toBe(userId);
    expect(ttls).toEqual([60, 60]);
  });

  it("destroys a session older than the absolute ttl", async () => {
    vi.useFakeTimers();
    const { store, redis } = fakeRedis();
    const id = await createSession(redis, userId, lifetime);
    vi.advanceTimersByTime(120_000);
    expect(await resolveSession(redis, id, lifetime)).toBeNull();
    expect(store.size).toBe(0);
  });

  it("rejects unknown, destroyed and malformed sessions", async () => {
    const { store, redis } = fakeRedis();
    expect(await resolveSession(redis, "unknown", lifetime)).toBeNull();
    const id = await createSession(redis, userId, lifetime);
    store.set(`session:${hashToken(id)}`, "not json");
    expect(await resolveSession(redis, id, lifetime)).toBeNull();
    store.set(`session:${hashToken(id)}`, JSON.stringify({ userId: "x", createdAt: "" }));
    expect(await resolveSession(redis, id, lifetime)).toBeNull();
    await destroySession(redis, id);
    expect(store.size).toBe(0);
  });

  it("peeks at a session without extending its lifetime", async () => {
    const { ttls, redis } = fakeRedis();
    const id = await createSession(redis, userId, lifetime);
    expect(await peekSession(redis, id, lifetime)).toBe(userId);
    expect(await peekSession(redis, "unknown", lifetime)).toBeNull();
    expect(ttls).toEqual([60]);
  });

  it("peeks past the absolute ttl as no session", async () => {
    vi.useFakeTimers();
    const { redis } = fakeRedis();
    const id = await createSession(redis, userId, lifetime);
    vi.advanceTimersByTime(119_000);
    expect(await peekSession(redis, id, lifetime)).toBe(userId);
    vi.advanceTimersByTime(1000);
    expect(await peekSession(redis, id, lifetime)).toBeNull();
  });

  it("revokes a session and reports whose it was", async () => {
    const { store, redis } = fakeRedis();
    const id = await createSession(redis, userId, lifetime);
    expect(await revokeSession(redis, id)).toBe(userId);
    expect(store.size).toBe(0);
    expect(await resolveSession(redis, id, lifetime)).toBeNull();
    expect(await revokeSession(redis, id)).toBeNull();
    const other = await createSession(redis, userId, lifetime);
    store.set(`session:${hashToken(other)}`, "not json");
    expect(await revokeSession(redis, other)).toBeNull();
    expect(store.size).toBe(0);
  });
});
