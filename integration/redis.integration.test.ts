import { Redis } from "ioredis";
import { afterAll, describe, expect, it } from "vitest";
import { loadEnv } from "./env";

const env = loadEnv();
const redis = new Redis(env["REDIS_URL"] ?? "", { maxRetriesPerRequest: 1 });

describe("redis", () => {
  afterAll(async () => {
    await redis.quit();
  });

  it("answers PING", async () => {
    expect(await redis.ping()).toBe("PONG");
  });

  it("stores and reads back a value", async () => {
    const key = `test:${crypto.randomUUID()}`;
    await redis.set(key, "hello virta", "EX", 30);
    expect(await redis.get(key)).toBe("hello virta");
    await redis.del(key);
  });
});
