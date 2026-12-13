import { randomUUID } from "node:crypto";
import { publishAccessChanged, type AccessChangedEvent } from "@virta/schema/access-events";
import { AccessRevalidation } from "../access-revalidation";
import { authDepsFrom, createAccessCheck, type AccessCheck } from "../auth";
import type { Config } from "../config";
import type { LockEnforcement } from "../lock-enforcement";
import type { Db } from "@virta/schema/db";
import type { Redis } from "ioredis";

/**
 * Real access re-validation against the test Postgres and Redis, on a private events channel.
 * `publish` sends an access event the way the API does.
 */
export async function startTestAccess(
  redis: Redis,
  deps: { config: Config; db: Db; locks: LockEnforcement },
  options: {
    channel?: string;
    intervalMs?: number;
    deadlineMs?: number;
    maxFailures?: number;
    maxConcurrentChecks?: number;
    check?: AccessCheck;
  } = {},
) {
  const channel = options.channel ?? `virta:test-access:${randomUUID()}`;
  const subscriber = redis.duplicate();
  const intervalMs = options.intervalMs ?? deps.config.COLLAB_ACCESS_RECHECK_INTERVAL_MS;
  const access = new AccessRevalidation({
    check: options.check ?? createAccessCheck(authDepsFrom(deps.config, deps.db, redis)),
    subscriber,
    locks: deps.locks,
    intervalMs,
    deadlineMs:
      options.deadlineMs ?? Math.max(deps.config.COLLAB_ACCESS_DEADLINE_MS, intervalMs * 2),
    maxConcurrentChecks: options.maxConcurrentChecks,
    maxFailures: options.maxFailures ?? deps.config.COLLAB_ACCESS_RECHECK_MAX_FAILURES,
    channel,
    log: () => undefined,
  });
  await access.start();
  return {
    access,
    publish: (event: AccessChangedEvent) => publishAccessChanged(redis, event, channel),
    async stop() {
      await access.stop();
      subscriber.disconnect();
    },
  };
}
