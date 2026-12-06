import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { AccessRevalidation, type AccessRevalidationSubscriber } from "./access-revalidation";
import { LockEnforcement, type LockEventSubscriber } from "./lock-enforcement";
import { createCollabServer } from "./server";
import type { AuthRedis } from "./auth";
import type { Db } from "@virta/schema/db";

describe("health endpoint", () => {
  // The health endpoint never opens a document: lock enforcement and access re-checks stay unstarted.
  const locks = new LockEnforcement({
    registry: { lease: () => Promise.resolve(null) },
    subscriber: new EventEmitter() as unknown as LockEventSubscriber,
  });
  const server = createCollabServer({
    config: {
      WEB_URL: "http://localhost:5180",
      SESSION_COOKIE_SECURE: false,
      SESSION_TTL_SECONDS: 3600,
      SESSION_ABSOLUTE_TTL: 7200,
      COLLAB_SERVICE_TOKEN: undefined,
    },
    db: {} as Db,
    redis: {} as AuthRedis,
    locks,
    access: new AccessRevalidation({
      check: () => Promise.resolve({ ok: true, role: null, canWrite: true }),
      subscriber: new EventEmitter() as unknown as AccessRevalidationSubscriber,
      locks,
      intervalMs: 60_000,
      deadlineMs: 120_000,
      maxFailures: 3,
    }),
  });

  afterEach(async () => {
    await server.close();
  });

  async function baseUrl(): Promise<string> {
    const { port } = await server.listen(0, "127.0.0.1");
    return `http://127.0.0.1:${port}`;
  }

  it("answers 200 on /health", async () => {
    const res = await fetch(`${await baseUrl()}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 404 elsewhere", async () => {
    const res = await fetch(`${await baseUrl()}/nope`);
    expect(res.status).toBe(404);
  });
});
