import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { auditLog, createDb, docs, users, type Db } from "@virta/schema/db";
import { LockedError } from "@virta/schema/errors";
import { LockRegistry, subscribeLockEvents } from "@virta/schema/lock-registry";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { LockEvent } from "@virta/schema/locks";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();
const redisUrl = (() => {
  const url = new URL(process.env["REDIS_URL"] ?? "");
  url.pathname = "/13";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

const TTL_SECONDS = 2;

async function readMailText(to: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const query = new URLSearchParams({ query: `to:"${to}"` });
    const res = await fetch(`${mailApi}/search?${query.toString()}`);
    const body = (await res.json()) as { messages: { ID: string }[] };
    const newest = body.messages[0];
    if (newest) {
      return ((await (await fetch(`${mailApi}/message/${newest.ID}`)).json()) as { Text: string })
        .Text;
    }
    await delay(100);
  }
  throw new Error(`No email for ${to}`);
}

type Grant = { token: string; actorName: string; since: string };

describe("lock registry", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const subscriber = new Redis(redisUrl);
  const events: LockEvent[] = [];
  let unsubscribe: () => Promise<void>;
  let db: Db;
  let app: NestExpressApplication;
  let base: string;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.2`;

  const call = (cookie: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const signIn = async (name: string) => {
    const address = email();
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip() },
      body: JSON.stringify({ email: address }),
    });
    expect(res.status).toBe(202);
    const link = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+)/.exec(
      await readMailText(address),
    )?.[1];
    const url = new URL(link ?? "");
    const verified = await fetch(`${base}${url.pathname}${url.search}`, { redirect: "manual" });
    const header = verified.headers.getSetCookie().find((c) => c.startsWith("virta_session="));
    if (!header) throw new Error("No session cookie");
    const cookie = header.split(";")[0] ?? "";
    const profile = (await (await call(cookie, "GET", "/auth/me")).json()) as { id: string };
    await db.update(users).set({ name }).where(eq(users.id, profile.id));
    return { cookie, id: profile.id, email: address };
  };

  const errorBody = async (res: Response) =>
    ((await res.json()) as { error: { code: string; details?: Record<string, string> } }).error;

  /** Owner (admin) creates a workspace with two editors and a viewer, a project and a page. */
  const setup = async () => {
    const owner = await signIn("Olga Owner");
    const alice = await signIn("Alice Editor");
    const bob = await signIn("Bob Editor");
    const viewer = await signIn("Vera Viewer");
    const workspace = (await (
      await call(owner.cookie, "POST", "/workspaces", { name: "Studio" })
    ).json()) as { id: string };
    for (const [member, role] of [
      [alice, "editor"],
      [bob, "editor"],
      [viewer, "viewer"],
    ] as const) {
      const res = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/members`, {
        email: member.email,
        role,
      });
      expect(res.status).toBe(201);
    }
    const project = (await (
      await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, { name: "Landing" })
    ).json()) as { id: string };
    const page = await call(owner.cookie, "POST", `/projects/${project.id}/pages`);
    const { sourceDocId } = (await page.json()) as { sourceDocId: string };
    return {
      owner,
      alice,
      bob,
      viewer,
      workspaceId: workspace.id,
      projectId: project.id,
      sourceDocId,
    };
  };

  const acquire = (cookie: string, projectId: string, objectId: string) =>
    call(cookie, "POST", `/projects/${projectId}/locks/${objectId}`);

  const eventsFor = (objectId: string) => events.filter((e) => e.objectId === objectId);

  const waitFor = async (condition: () => boolean, timeoutMs = 5000) => {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
      await delay(25);
    }
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();
    unsubscribe = await subscribeLockEvents(subscriber, (event) => events.push(event));
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      LOCK_TTL_SECONDS: String(TTL_SECONDS),
      LOCK_SWEEP_INTERVAL_MS: "100",
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CONFIG)
      .useValue(config)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttp(app, config);
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });

  afterAll(async () => {
    await unsubscribe();
    subscriber.disconnect();
    await app.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("requires authentication", async () => {
    const id = randomUUID();
    expect((await call(undefined, "POST", `/projects/${id}/locks/${id}`)).status).toBe(401);
    expect((await call(undefined, "GET", `/projects/${id}/locks/${id}`)).status).toBe(401);
  });

  it("lets exactly one of many concurrent acquires win and tells the losers who holds it", async () => {
    const registry = new LockRegistry(redis);
    const projectId = randomUUID();
    const objectId = randomUUID();
    const actors = Array.from({ length: 25 }, (_, i) => ({
      actorId: randomUUID(),
      actorKind: "user" as const,
      actorName: `Actor ${i}`,
    }));

    const results = await Promise.allSettled(
      actors.map((actor) => registry.acquire(projectId, objectId, actor)),
    );

    const winners = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    const losers = results.flatMap((r) => (r.status === "rejected" ? [r.reason as unknown] : []));
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(actors.length - 1);
    const winner = winners[0];
    if (!winner) throw new Error("no winner");
    for (const loser of losers) {
      expect(loser).toBeInstanceOf(LockedError);
      expect(loser).toMatchObject({ holder: winner.actorName, since: winner.since });
    }
    await waitFor(() => eventsFor(objectId).length >= 1);
    expect(eventsFor(objectId)).toHaveLength(1);
  });

  it("serves concurrent REST acquires with one 200 and 423 carrying holder and since", async () => {
    const { alice, bob, projectId, sourceDocId } = await setup();

    const responses = await Promise.all([
      acquire(alice.cookie, projectId, sourceDocId),
      acquire(bob.cookie, projectId, sourceDocId),
    ]);

    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 423]);
    const won = responses.find((r) => r.status === 200);
    const lost = responses.find((r) => r.status === 423);
    const grant = (await won?.json()) as Grant;
    const error = await errorBody(lost as Response);
    expect(error.code).toBe("locked");
    expect(error.details).toEqual({ holder: grant.actorName, since: grant.since });
  });

  it("renews idempotently for the same actor and keeps the token and since", async () => {
    const { alice, projectId, sourceDocId } = await setup();
    const first = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;
    const second = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;
    expect(second.token).toBe(first.token);
    expect(second.since).toBe(first.since);
    expect(eventsFor(sourceDocId)).toHaveLength(1);
  });

  it("reports the holder on GET without exposing the token", async () => {
    const { alice, bob, projectId, sourceDocId } = await setup();
    const free = await call(bob.cookie, "GET", `/projects/${projectId}/locks/${sourceDocId}`);
    expect(await free.json()).toEqual({ holder: null });
    const grant = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;
    const held = await call(bob.cookie, "GET", `/projects/${projectId}/locks/${sourceDocId}`);
    const body = (await held.json()) as { holder: Record<string, string> };
    expect(body.holder).toMatchObject({ actorName: "Alice Editor", since: grant.since });
    expect(body.holder).not.toHaveProperty("token");
  });

  it("lists the live locks of a project without tokens, other projects, or expired ones", async () => {
    const { owner, alice, bob, viewer, projectId, sourceDocId } = await setup();
    const other = await setup();
    const listPath = `/projects/${projectId}/locks`;
    type Listed = { locks: { objectId: string; holder: Record<string, string> }[] };
    const list = async (cookie: string) =>
      (await (await call(cookie, "GET", listPath)).json()) as Listed;

    expect((await list(viewer.cookie)).locks).toEqual([]);
    const second = (await (
      await call(owner.cookie, "POST", `/projects/${projectId}/pages`)
    ).json()) as {
      sourceDocId: string;
    };
    const grantA = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;
    const grantB = (await (
      await acquire(bob.cookie, projectId, second.sourceDocId)
    ).json()) as Grant;
    await acquire(other.alice.cookie, other.projectId, other.sourceDocId);

    const body = await list(viewer.cookie);
    expect(body.locks.map((l) => l.objectId).sort()).toEqual(
      [sourceDocId, second.sourceDocId].sort(),
    );
    const aliceLock = body.locks.find((l) => l.objectId === sourceDocId);
    expect(aliceLock?.holder).toMatchObject({ actorName: "Alice Editor", since: grantA.since });
    expect(JSON.stringify(body)).not.toContain("token");
    const otherBody = (await (
      await call(other.owner.cookie, "GET", `/projects/${other.projectId}/locks`)
    ).json()) as Listed;
    expect(otherBody.locks.map((l) => l.objectId)).toEqual([other.sourceDocId]);

    expect((await call(undefined, "GET", listPath)).status).toBe(401);
    expect((await call(other.alice.cookie, "GET", listPath)).status).toBe(403);

    await call(bob.cookie, "DELETE", `${listPath}/${second.sourceDocId}`, { token: grantB.token });
    expect((await list(viewer.cookie)).locks.map((l) => l.objectId)).toEqual([sourceDocId]);

    await waitFor(() => eventsFor(sourceDocId).some((e) => e.type === "expired"), 6000);
    expect((await list(viewer.cookie)).locks).toEqual([]);
  });

  it("restricts heartbeat and release to the holder's token", async () => {
    const { alice, bob, projectId, sourceDocId } = await setup();
    const path = `/projects/${projectId}/locks/${sourceDocId}`;
    const grant = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;

    expect(
      (await call(alice.cookie, "POST", `${path}/heartbeat`, { token: grant.token })).status,
    ).toBe(200);
    const foreignBeat = await call(bob.cookie, "POST", `${path}/heartbeat`, { token: grant.token });
    expect(foreignBeat.status).toBe(423);
    const foreignRelease = await call(bob.cookie, "DELETE", path, { token: grant.token });
    expect(foreignRelease.status).toBe(423);
    const staleRelease = await call(alice.cookie, "DELETE", path, { token: "stale" });
    expect((await errorBody(staleRelease)).code).toBe("conflict");

    const released = await call(alice.cookie, "DELETE", path, { token: grant.token });
    expect(await released.json()).toEqual({ released: true });
    const again = await call(alice.cookie, "DELETE", path, { token: grant.token });
    expect(await again.json()).toEqual({ released: false });
    const beatAfter = await call(alice.cookie, "POST", `${path}/heartbeat`, { token: grant.token });
    expect((await errorBody(beatAfter)).code).toBe("conflict");

    const second = (await (await acquire(bob.cookie, projectId, sourceDocId)).json()) as Grant;
    expect(second.token).not.toBe(grant.token);
  });

  it("does not let a stale token of the same actor release a re-acquired lock", async () => {
    const { alice, projectId, sourceDocId } = await setup();
    const path = `/projects/${projectId}/locks/${sourceDocId}`;
    const old = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;
    await call(alice.cookie, "DELETE", path, { token: old.token });
    const fresh = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;

    const stale = await call(alice.cookie, "DELETE", path, { token: old.token });
    expect(stale.status).toBe(409);
    const held = await call(alice.cookie, "GET", path);
    expect(((await held.json()) as { holder: unknown }).holder).not.toBeNull();
    expect(fresh.token).not.toBe(old.token);
  });

  it("requires edit rights to acquire and a project document as target", async () => {
    const { alice, viewer, projectId, sourceDocId } = await setup();
    expect((await acquire(viewer.cookie, projectId, sourceDocId)).status).toBe(403);
    expect((await acquire(alice.cookie, projectId, randomUUID())).status).toBe(404);
    const [root] = await db
      .select({ id: docs.id })
      .from(docs)
      .where(and(eq(docs.ownerId, projectId), eq(docs.kind, "project")));
    expect((await acquire(alice.cookie, projectId, root?.id ?? "")).status).toBe(404);
    expect((await acquire(alice.cookie, projectId, "not-a-uuid")).status).toBe(400);
  });

  it("forbids force release to non-admins and lets admins do it with an audit entry", async () => {
    const { owner, alice, bob, workspaceId, projectId, sourceDocId } = await setup();
    const path = `/projects/${projectId}/locks/${sourceDocId}`;
    await acquire(alice.cookie, projectId, sourceDocId);

    const denied = await call(bob.cookie, "POST", `${path}/force-release`);
    expect(denied.status).toBe(403);
    expect(await (await call(alice.cookie, "GET", path)).json()).toMatchObject({
      holder: { actorName: "Alice Editor" },
    });

    const forced = await call(owner.cookie, "POST", `${path}/force-release`);
    expect(forced.status).toBe(200);
    expect(await forced.json()).toMatchObject({
      released: true,
      holder: { actorName: "Alice Editor" },
    });
    expect(await (await call(alice.cookie, "GET", path)).json()).toEqual({ holder: null });
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "lock.force_release")));
    expect(entry).toMatchObject({ actorId: owner.id, actorKind: "user", target: sourceDocId });
    await waitFor(() => eventsFor(sourceDocId).some((e) => e.type === "force_released"));
    expect(eventsFor(sourceDocId).at(-1)).toMatchObject({
      type: "force_released",
      by: owner.id,
      holder: { actorName: "Alice Editor" },
    });
  });

  it("publishes an event for every change but not for renewals", async () => {
    const { alice, bob, projectId, sourceDocId } = await setup();
    const path = `/projects/${projectId}/locks/${sourceDocId}`;
    const grant = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;
    await call(alice.cookie, "POST", `${path}/heartbeat`, { token: grant.token });
    await acquire(alice.cookie, projectId, sourceDocId);
    await acquire(bob.cookie, projectId, sourceDocId);
    await call(alice.cookie, "DELETE", path, { token: grant.token });

    await waitFor(() => eventsFor(sourceDocId).length >= 2);
    await delay(100);
    expect(eventsFor(sourceDocId).map((e) => e.type)).toEqual(["acquired", "released"]);
    expect(eventsFor(sourceDocId)[0]).toMatchObject({
      projectId,
      holder: { actorName: "Alice Editor", actorKind: "user" },
    });
    expect(JSON.stringify(eventsFor(sourceDocId))).not.toContain(grant.token);
  });

  it("expires a lock without heartbeat, announces it, and keeps a heartbeated lock alive", async () => {
    const { alice, bob, projectId, sourceDocId } = await setup();
    const path = `/projects/${projectId}/locks/${sourceDocId}`;
    const grant = (await (await acquire(alice.cookie, projectId, sourceDocId)).json()) as Grant;

    await delay((TTL_SECONDS * 1000) / 2 + 200);
    await call(alice.cookie, "POST", `${path}/heartbeat`, { token: grant.token });
    await delay((TTL_SECONDS * 1000) / 2 + 200);
    expect(
      ((await (await call(bob.cookie, "GET", path)).json()) as { holder: unknown }).holder,
    ).not.toBeNull();

    await waitFor(() => eventsFor(sourceDocId).some((e) => e.type === "expired"), 6000);
    expect(
      ((await (await call(bob.cookie, "GET", path)).json()) as { holder: unknown }).holder,
    ).toBeNull();
    expect(eventsFor(sourceDocId).filter((e) => e.type === "expired")).toHaveLength(1);
    expect((await acquire(bob.cookie, projectId, sourceDocId)).status).toBe(200);
  });

  it("emits expiry exactly once with several sweepers running", async () => {
    const short = new LockRegistry(redis, { ttlSeconds: 0.3 });
    const projectId = randomUUID();
    const objectId = randomUUID();
    await short.acquire(projectId, objectId, {
      actorId: randomUUID(),
      actorKind: "agent",
      actorName: "Desk Agent · Maya",
    });
    await delay(400);
    await Promise.all([short.sweepExpired(), short.sweepExpired(), short.sweepExpired()]);
    await waitFor(() => eventsFor(objectId).some((e) => e.type === "expired"));
    await delay(200);
    expect(eventsFor(objectId).filter((e) => e.type === "expired")).toHaveLength(1);
  });
});
