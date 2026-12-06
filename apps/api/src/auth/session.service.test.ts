import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionService } from "./session.service";
import type { AccessEventsService } from "../access/access-events.service";
import type { Config } from "../config/config";
import type { Redis } from "ioredis";

function setup(absoluteTtl: number) {
  const store = new Map<string, string>();
  const redis = {
    set: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve("OK");
    },
    getex: (key: string) => Promise.resolve(store.get(key) ?? null),
    del: (key: string) => Promise.resolve(store.delete(key) ? 1 : 0),
    getdel: (key: string) => {
      const value = store.get(key) ?? null;
      store.delete(key);
      return Promise.resolve(value);
    },
  } as unknown as Redis;
  const config = { SESSION_TTL_SECONDS: 3600, SESSION_ABSOLUTE_TTL: absoluteTtl } as Config;
  const changed = vi.fn<AccessEventsService["changed"]>(() => Promise.resolve());
  const accessEvents = { changed } as unknown as AccessEventsService;
  return { store, changed, service: new SessionService(redis, config, accessEvents) };
}

const userId = "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";

describe("SessionService absolute lifetime", () => {
  afterEach(() => vi.useRealTimers());

  it("resolves a session younger than the absolute ttl", async () => {
    vi.useFakeTimers();
    const { service } = setup(120);
    const id = await service.create(userId);
    vi.advanceTimersByTime(119_000);
    expect(await service.resolve(id)).toBe(userId);
  });

  it("rejects and destroys a session older than the absolute ttl even if active", async () => {
    vi.useFakeTimers();
    const { service, store } = setup(120);
    const id = await service.create(userId);
    vi.advanceTimersByTime(60_000);
    expect(await service.resolve(id)).toBe(userId);
    vi.advanceTimersByTime(60_000);
    expect(await service.resolve(id)).toBeNull();
    expect(store.size).toBe(0);
  });

  it("rejects a record with an unparseable createdAt", async () => {
    const { service, store } = setup(120);
    const id = await service.create(userId);
    const [key] = [...store.keys()];
    store.set(key ?? "", JSON.stringify({ userId, createdAt: "garbage" }));
    expect(await service.resolve(id)).toBeNull();
  });
});

describe("SessionService.destroy", () => {
  it("revokes the session and tells live connections of its user to re-authorize", async () => {
    const { service, store, changed } = setup(120);
    const id = await service.create(userId);
    await service.destroy(id);
    expect(store.size).toBe(0);
    expect(changed).toHaveBeenCalledExactlyOnceWith({ userId });
  });

  it("publishes nothing for an unknown session", async () => {
    const { service, changed } = setup(120);
    await service.destroy("unknown");
    expect(changed).not.toHaveBeenCalled();
  });
});
