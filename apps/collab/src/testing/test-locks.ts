import { randomUUID } from "node:crypto";
import { LockRegistry } from "@virta/schema/lock-registry";
import { LockEnforcement } from "../lock-enforcement";
import type { Redis } from "ioredis";

/**
 * Real lock enforcement against the test Redis, on a private events channel. Tests that need a
 * writable source subdocument acquire the lock for the editing user through `registry`.
 */
export async function startTestLocks(redis: Redis) {
  const channel = `virta:test-locks:${randomUUID()}`;
  const subscriber = redis.duplicate();
  const registry = new LockRegistry(redis, { channel });
  const locks = new LockEnforcement({ registry, subscriber, channel, log: () => undefined });
  await locks.start();
  return {
    locks,
    registry,
    async stop() {
      await locks.stop();
      subscriber.disconnect();
    },
  };
}
