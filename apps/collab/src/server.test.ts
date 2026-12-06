import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { AccessRevalidation, type AccessRevalidationSubscriber } from "./access-revalidation";
import { LockEnforcement, type LockEventSubscriber } from "./lock-enforcement";
import { createCollabServer } from "./server";
import type { AuthRedis } from "./auth";
import type { Db } from "@virta/schema/db";

/** A server that never opens a document: lock enforcement and access re-checks stay unstarted. */
function createBareServer(maxMessageBytes = 16 * 1024 * 1024) {
  const locks = new LockEnforcement({
    registry: { lease: () => Promise.resolve(null) },
    subscriber: new EventEmitter() as unknown as LockEventSubscriber,
  });
  return createCollabServer({
    config: {
      WEB_URL: "http://localhost:5180",
      SESSION_COOKIE_SECURE: false,
      SESSION_TTL_SECONDS: 3600,
      SESSION_ABSOLUTE_TTL: 7200,
      COLLAB_SERVICE_TOKEN: undefined,
      COLLAB_MAX_MESSAGE_BYTES: maxMessageBytes,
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
}

describe("message size limit", () => {
  it("closes a socket that sends a message above the limit", async () => {
    const server = createBareServer(64 * 1024);
    try {
      const { port } = await server.listen(0, "127.0.0.1");
      const socket = new WebSocket(`ws://127.0.0.1:${port}`, {
        headers: { origin: "http://localhost:5180" },
      });
      await new Promise((resolve, reject) => {
        socket.once("open", resolve);
        socket.once("error", reject);
      });
      const closed = new Promise<number>((resolve) => {
        socket.once("close", (code) => resolve(code));
      });
      socket.send(new Uint8Array(64 * 1024 + 1));
      expect(await closed).toBe(1009);
    } finally {
      await server.close();
    }
  });
});

describe("health endpoint", () => {
  const server = createBareServer();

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
