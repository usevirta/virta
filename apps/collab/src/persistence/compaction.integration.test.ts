import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { createProjectDoc, CURRENT_SCHEMA_VERSION, documentName } from "@virta/schema";
import {
  applyStoredDoc,
  createDb,
  docCheckpoints,
  docs,
  docUpdates,
  loadDocState,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { QUEUE_NAMES } from "@virta/schema/queues";
import { createSession } from "@virta/schema/session";
import { Queue, Worker } from "bullmq";
import { asc, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { loadConfig, type Config } from "../config";
import { createCollabServer, type CollabServer } from "../server";
import { startTestAccess } from "../testing/test-access";
import { startTestLocks } from "../testing/test-locks";
import { createCompactionQueue, createCompactionScheduler, createPersistence } from ".";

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
  url.pathname = "/12";
  return url.toString();
})();

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const snapshot = (doc: Y.Doc) =>
  Object.fromEntries([...doc.share.keys()].sort().map((key) => [key, doc.getMap(key).toJSON()]));

describe("checkpoint compaction", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let config: Config;
  let cookie = "";
  const ids = { user: randomUUID(), workspace: randomUUID() };
  const cleanup: (() => Promise<unknown>)[] = [];

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();
    await db
      .insert(users)
      .values({ id: ids.user, email: `u-${ids.user}@example.com`, name: "Editor" });
    await db
      .insert(workspaces)
      .values({ id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: ids.workspace, userId: ids.user, role: "editor" });
    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      WEB_URL: "http://localhost:5180",
      SESSION_COOKIE_SECURE: "false",
    });
    cookie = `virta_session=${await createSession(redis, ids.user, {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    })}`;
  });

  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
    await redis.flushdb();
  });

  afterAll(async () => {
    await db.$client.end();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  async function seedProject(): Promise<{ docId: string; seed: Uint8Array }> {
    const projectId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId: ids.workspace,
      name: "Site",
      slug: `site-${projectId}`,
      createdBy: ids.user,
    });
    const [doc] = await db
      .insert(docs)
      .values({ kind: "project", ownerId: projectId, schemaVersion: CURRENT_SCHEMA_VERSION })
      .returning({ id: docs.id });
    if (!doc) throw new Error("doc insert returned no row");
    const seed = Y.encodeStateAsUpdate(
      createProjectDoc(
        {
          settings: {
            breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
            defaultBreakpointId: "desktop",
            visualEditor: { writeTailwind: false },
          },
          libraryPrefix: "app",
        },
        "system",
      ),
    );
    await db.insert(docCheckpoints).values({ docId: doc.id, state: seed, uptoUpdateId: 0n });
    return { docId: doc.id, seed };
  }

  const checkpointsOf = (docId: string) =>
    db
      .select({ uptoUpdateId: docCheckpoints.uptoUpdateId, state: docCheckpoints.state })
      .from(docCheckpoints)
      .where(eq(docCheckpoints.docId, docId))
      .orderBy(asc(docCheckpoints.uptoUpdateId));

  it("compacts after 500 updates and loading from the checkpoint equals loading from scratch", async () => {
    const { docId, seed } = await seedProject();

    const compactionQueue = createCompactionQueue(new Redis(redisUrl, { maxRetriesPerRequest: 1 }));
    cleanup.push(() => compactionQueue.close());
    // The real worker app, as its own process, on the same Postgres and Redis.
    const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: resolve(root, "apps/worker"),
      env: {
        ...process.env,
        NODE_ENV: "test",
        DATABASE_URL: testUrl,
        REDIS_URL: redisUrl,
        WORKER_PORT: "0",
      },
      stdio: "ignore",
    });
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    cleanup.push(async () => {
      child.kill("SIGTERM");
      await exited;
    });

    const compaction = createCompactionScheduler({
      enqueue: (docId) => compactionQueue.enqueue(docId),
      everyUpdates: 500,
      activityMs: 600_000,
      onError: (error) => {
        throw error;
      },
    });
    cleanup.push(() => Promise.resolve(compaction.dispose()));
    const persistence = createPersistence({
      db,
      flushIntervalMs: 100,
      flushMaxUpdates: 100,
      onPersisted: (docId, count) => {
        compaction.recordPersisted(docId, count);
      },
    });
    const testLocks = await startTestLocks(redis);
    cleanup.push(() => testLocks.stop());
    const testAccess = await startTestAccess(redis, { config, db, locks: testLocks.locks });
    cleanup.push(() => testAccess.stop());
    const server: CollabServer = createCollabServer({
      config,
      db,
      redis,
      locks: testLocks.locks,
      access: testAccess.access,
      extensions: [persistence],
    });
    cleanup.push(() => server.close());
    const { port } = await server.listen(0, "127.0.0.1");

    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { cookie } });
      }
    }
    const doc = new Y.Doc();
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: `ws://127.0.0.1:${port}`,
      WebSocketPolyfill: HeaderWebSocket,
    });
    const provider = new HocuspocusProvider({
      websocketProvider,
      name: documentName(docId),
      document: doc,
    });
    cleanup.push(() => {
      provider.destroy();
      websocketProvider.destroy();
      return Promise.resolve();
    });
    provider.attach();
    await waitFor(() => provider.isSynced, "initial sync");

    for (let i = 0; i < 500; i++) doc.getMap("probe").set(`k${i}`, i);

    await waitFor(async () => (await checkpointsOf(docId)).length === 2, "compaction checkpoint");
    const checkpoints = await checkpointsOf(docId);
    const compacted = checkpoints[1];
    expect(compacted?.uptoUpdateId ?? 0n).toBeGreaterThan(0n);

    // Updates are never deleted.
    const total = await db.$count(docUpdates, eq(docUpdates.docId, docId));
    expect(total).toBeGreaterThanOrEqual(500);

    // Loading from the checkpoint (plus whatever followed it) equals replaying from scratch.
    await waitFor(
      async () => (await db.$count(docUpdates, eq(docUpdates.docId, docId))) === 500,
      "all updates persisted",
    );
    const fromCheckpoint = new Y.Doc();
    const stored = await loadDocState(db, docId);
    expect(stored?.checkpointUptoUpdateId).toBe(compacted?.uptoUpdateId);
    if (!stored) throw new Error("document not found");
    applyStoredDoc(fromCheckpoint, stored);

    const fromScratch = new Y.Doc();
    const all = await db
      .select({ update: docUpdates.update })
      .from(docUpdates)
      .where(eq(docUpdates.docId, docId))
      .orderBy(asc(docUpdates.id));
    applyStoredDoc(fromScratch, { checkpoint: seed, updates: all.map((row) => row.update) });

    expect(snapshot(fromCheckpoint)).toEqual(snapshot(fromScratch));
    expect(Y.encodeStateVector(fromCheckpoint)).toEqual(Y.encodeStateVector(fromScratch));
    expect(Object.keys(snapshot(fromCheckpoint)["probe"] as object)).toHaveLength(500);
  });

  it("runs one job for concurrent enqueues of the same document, and allows a later one", async () => {
    const { docId } = await seedProject();
    const other = randomUUID();
    const compactionQueue = createCompactionQueue(new Redis(redisUrl, { maxRetriesPerRequest: 1 }));
    cleanup.push(() => compactionQueue.close());
    const inspector = new Queue("compact-doc", { connection: new Redis(redisUrl) });
    cleanup.push(() => inspector.close());

    await Promise.all(Array.from({ length: 25 }, () => compactionQueue.enqueue(docId)));
    await compactionQueue.enqueue(other);
    expect((await inspector.getJobCounts("waiting")).waiting).toBe(2);

    const handled: string[] = [];
    const worker = new Worker<{ docId: string }>(
      QUEUE_NAMES.compactDoc,
      (job) => {
        handled.push(job.data.docId);
        return Promise.resolve();
      },
      { connection: new Redis(redisUrl, { maxRetriesPerRequest: null }), concurrency: 4 },
    );
    cleanup.push(() => worker.close());
    await waitFor(() => handled.length === 2, "both jobs");
    await waitFor(
      async () => (await inspector.getJobCountByTypes("completed", "active")) === 0,
      "job cleanup",
    );
    expect([...handled].sort()).toEqual([docId, other].sort());

    // The finished job left no trace, so the same document can be compacted again.
    await compactionQueue.enqueue(docId);
    await waitFor(() => handled.length === 3, "second compaction of the same document");
    expect(handled.filter((id) => id === docId)).toHaveLength(2);
  });
});
