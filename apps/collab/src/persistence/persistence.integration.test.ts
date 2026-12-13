import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { IncomingMessage, MessageType, OutgoingMessage, type Extension } from "@hocuspocus/server";
import {
  BoardId,
  canOpen,
  CollabPersistenceMessage,
  createProjectDoc,
  CURRENT_SCHEMA_VERSION,
  documentName,
} from "@virta/schema";
import { ACCESS_EVENTS_CHANNEL } from "@virta/schema/access-events";
import { agentCollabToken, generateAgentSessionSecret } from "@virta/schema/agent-sessions";
import {
  agentSessions,
  apiTokens,
  comments,
  commentThreads,
  createDb,
  docCheckpoints,
  docs,
  docUpdates,
  projects,
  projectVersions,
  projectVersionSources,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { restoreKeys } from "@virta/schema/db/restore-request";
import { docFlushKeys } from "@virta/schema/doc-flush";
import { DocFlushClient } from "@virta/schema/doc-flush/client";
import { createSession, hashToken } from "@virta/schema/session";
import { asc, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { loadConfig, type Config } from "../config";
import { DocHolders, startDocFlushResponder } from "../doc-flush";
import { createCollabServer, type CollabServer } from "../server";
import { startTestAccess } from "../testing/test-access";
import { startTestLocks } from "../testing/test-locks";
import { AutomaticVersions } from "../versions/auto";
import { ProjectVersions } from "../versions/capture";
import { restoreVersion, startRestoreResponder } from "../versions/restore";
import {
  createDocStore,
  createPersistence,
  hydrate,
  type LogEntry,
  type Persistence,
  type PersistenceOptions,
} from ".";
import type { ConnectionContext } from "../auth";
import type { LockRegistry } from "@virta/schema/lock-registry";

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

const SERVICE_TOKEN = "service-token-for-persistence-integration-tests";
const LONG_INTERVAL_MS = 60_000;

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Every top-level type of a document as JSON, for state comparisons across reloads. */
function snapshot(doc: Y.Doc): Record<string, unknown> {
  return Object.fromEntries(
    [...doc.share.keys()].sort().map((key) => [key, doc.getMap(key).toJSON()]),
  );
}

describe("collab persistence", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const logs: LogEntry[] = [];
  let db: Db;
  let config: Config;
  let editorCookie = "";
  let viewerCookie = "";
  /** Size of every batch written, per document: one entry per INSERT. */
  let appended = new Map<string, number[]>();
  let servers: CollabServer[] = [];
  let lockHandles: { stop(): Promise<void> }[] = [];
  let providers: HocuspocusProvider[] = [];
  /** While set, every read and write of documents in Postgres fails, as during an outage. */
  let databaseDown = false;

  const ids = {
    editor: randomUUID(),
    viewer: randomUUID(),
    workspace: randomUUID(),
  };

  async function startServer(
    flushIntervalMs: number,
    limits: Pick<PersistenceOptions, "docLimit" | "maxBufferedBytes"> = {},
    extensions: Extension<ConnectionContext>[] = [],
    accessChannel?: string,
  ): Promise<{
    server: CollabServer;
    url: string;
    persistence: Persistence;
    registry: LockRegistry;
  }> {
    const store = createDocStore(db);
    const reachable = () => {
      if (databaseDown) throw new Error("connection refused");
    };
    const persistence = createPersistence({
      db,
      store: {
        load: async (docId) => {
          reachable();
          return store.load(docId);
        },
        append: async (docId, updates) => {
          reachable();
          await store.append(docId, updates);
          appended.set(docId, [...(appended.get(docId) ?? []), updates.length]);
        },
        recordMigration: async (docId, migration, schemaVersion) => {
          reachable();
          await store.recordMigration(docId, migration, schemaVersion);
        },
      },
      flushIntervalMs,
      flushMaxUpdates: 100,
      retry: { initialDelayMs: 50, maxDelayMs: 200 },
      log: (entry) => logs.push(entry),
      ...limits,
    });
    const testLocks = await startTestLocks(redis);
    lockHandles.push(testLocks);
    const testAccess = await startTestAccess(
      redis,
      { config, db, locks: testLocks.locks },
      { channel: accessChannel },
    );
    lockHandles.push(testAccess);
    const server = createCollabServer({
      config,
      db,
      redis,
      locks: testLocks.locks,
      access: testAccess.access,
      extensions: [persistence, ...extensions],
      refuseOnArrival: (data) => persistence.refusal(data),
    });
    servers.push(server);
    const { port } = await server.listen(0, "127.0.0.1");
    return { server, url: `ws://127.0.0.1:${port}`, persistence, registry: testLocks.registry };
  }

  async function connect(
    url: string,
    docId: string,
    auth: { cookie: string } | { token: string },
  ): Promise<{ provider: HocuspocusProvider; doc: Y.Doc; saves: CollabPersistenceMessage[] }> {
    const headers = "cookie" in auth ? { cookie: auth.cookie } : {};
    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers });
      }
    }
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({
      websocketProvider: new HocuspocusProviderWebsocket({
        url,
        WebSocketPolyfill: HeaderWebSocket,
      }),
      name: documentName(docId),
      document: doc,
      token: "token" in auth ? auth.token : null,
    });
    providers.push(provider);
    // Persistence messages, in order. Like the web client, the provider sends what the server
    // lacks again once it accepts updates again.
    const saves: CollabPersistenceMessage[] = [];
    provider.on("stateless", ({ payload }: { payload: string }) => {
      const parsed = CollabPersistenceMessage.safeParse(JSON.parse(payload));
      if (!parsed.success) return;
      const message = parsed.data;
      const resumed = saves.at(-1)?.accepting === false && message.accepting;
      saves.push(message);
      if (resumed) provider.forceSync();
    });
    provider.attach();
    await waitFor(() => provider.isSynced, "initial sync");
    return { provider, doc, saves };
  }

  function disconnect(provider: HocuspocusProvider): void {
    provider.destroy();
    provider.configuration.websocketProvider.destroy();
  }

  /** A project with its root document and the initial checkpoint, as the projects API creates it. */
  async function seedProject(
    state: Uint8Array = Y.encodeStateAsUpdate(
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
    ),
    schemaVersion = CURRENT_SCHEMA_VERSION,
  ): Promise<string> {
    const projectId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      workspaceId: ids.workspace,
      name: "Site",
      slug: `site-${projectId}`,
      createdBy: ids.editor,
    });
    const [doc] = await db
      .insert(docs)
      .values({ kind: "project", ownerId: projectId, schemaVersion })
      .returning({ id: docs.id });
    if (!doc) throw new Error("doc insert returned no row");
    await db.insert(docCheckpoints).values({ docId: doc.id, state, uptoUpdateId: 0n });
    return doc.id;
  }

  const rowsOf = (docId: string) =>
    db
      .select({
        id: docUpdates.id,
        actorId: docUpdates.actorId,
        actorKind: docUpdates.actorKind,
      })
      .from(docUpdates)
      .where(eq(docUpdates.docId, docId))
      .orderBy(asc(docUpdates.id));

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();

    await db.insert(users).values([
      { id: ids.editor, email: `editor-${ids.editor}@example.com`, name: "Editor" },
      { id: ids.viewer, email: `viewer-${ids.viewer}@example.com`, name: "Viewer" },
    ]);
    await db
      .insert(workspaces)
      .values({ id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` });
    await db.insert(workspaceMembers).values([
      { workspaceId: ids.workspace, userId: ids.editor, role: "editor" },
      { workspaceId: ids.workspace, userId: ids.viewer, role: "viewer" },
    ]);

    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      WEB_URL: "http://localhost:5180",
      SESSION_COOKIE_SECURE: "false",
      COLLAB_SERVICE_TOKEN: SERVICE_TOKEN,
      COLLAB_AGENT_TOKEN: randomUUID(),
    });
    const sessionOptions = {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    };
    editorCookie = `virta_session=${await createSession(redis, ids.editor, sessionOptions)}`;
    viewerCookie = `virta_session=${await createSession(redis, ids.viewer, sessionOptions)}`;
  });

  afterEach(async () => {
    // Closing a server flushes its buffers: Postgres must be reachable.
    databaseDown = false;
    for (const provider of providers) disconnect(provider);
    providers = [];
    for (const server of servers) await server.close();
    servers = [];
    for (const handle of lockHandles) await handle.stop();
    lockHandles = [];
    appended = new Map();
    expect(logs).toEqual([]);
  });

  afterAll(async () => {
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("restores both clients, keeps earlier updates and comments, and refuses a foreign lock", async () => {
    const rootId = await seedProject(),
      page = randomUUID();
    const [root] = await db.select().from(docs).where(eq(docs.id, rootId));
    const projectId = root!.ownerId;
    await db
      .insert(docs)
      .values({ id: page, kind: "page", ownerId: projectId, parentDocId: rootId });
    const { server, url, persistence, registry: locks } = await startServer(LONG_INTERVAL_MS);
    const a = await connect(url, rootId, { cookie: editorCookie }),
      b = await connect(url, rootId, { cookie: viewerCookie });
    const mine = await locks.acquire(projectId, page, {
      actorKind: "user",
      actorId: ids.editor,
      actorName: "Editor",
    });
    const source = await connect(url, page, { cookie: editorCookie }),
      observer = await connect(url, page, { cookie: viewerCookie });
    const versions = new ProjectVersions(db, async (id) => {
      await persistence.flushDoc(id);
    });
    a.doc.getMap("boards").set("title", "Original");
    source.doc.getText("html").insert(0, "Old");
    await waitFor(
      () =>
        b.doc.getMap("boards").get("title") === "Original" &&
        observer.doc.getText("html").toJSON() === "Old",
      "original edits",
    );
    const version = await versions.captureProjectVersion(
      projectId,
      "named",
      "Review",
      undefined,
      ids.editor,
    );
    const expected = snapshot(b.doc);
    a.doc.getMap("boards").set("title", "Later");
    source.doc.getText("html").insert(3, " page");
    await waitFor(
      () =>
        b.doc.getMap("boards").get("title") === "Later" &&
        observer.doc.getText("html").toJSON() === "Old page",
      "later edits",
    );
    const boardId = BoardId.parse("board0000001");
    const [thread] = await db
      .insert(commentThreads)
      .values({
        projectId,
        boardId,
        createdBy: ids.editor,
        anchor: { kind: "board", boardId, x: 0, y: 0 },
      })
      .returning();
    const [comment] = await db
      .insert(comments)
      .values({
        threadId: thread!.id,
        authorId: ids.editor,
        authorKind: "user",
        body: { text: "Keep me" },
      })
      .returning();
    await persistence.flushAll();
    const earlier = await rowsOf(rootId);
    await locks.release(projectId, page, ids.editor, mine.token);
    const restore = () =>
      restoreVersion(
        { db, versions, server: server.hocuspocus, locks },
        { projectId, versionId: version!.id, userId: ids.editor },
      );
    const grant = await locks.acquire(projectId, page, {
      actorKind: "user",
      actorId: ids.viewer,
      actorName: "Peer",
    });
    await expect(restore()).rejects.toMatchObject({ code: "locked" });
    expect(b.doc.getMap("boards").get("title")).toBe("Later");
    await locks.release(projectId, page, ids.viewer, grant.token);
    const safetyId = await restore();
    await waitFor(
      () =>
        [a, b].every((c) => c.doc.getMap("boards").get("title") === "Original") &&
        [source, observer].every((c) => c.doc.getText("html").toJSON() === "Old"),
      "restored replicas",
    );
    expect(snapshot(b.doc)).toEqual(expected);
    const safety = await versions.loadProjectVersion(projectId, safetyId);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, safety.root.state);
    expect(copy.getMap("boards").get("title")).toBe("Later");
    const after = await rowsOf(rootId);
    expect(after.slice(0, -1)).toEqual(earlier);
    expect(after.at(-1)?.actorId).toBe(ids.editor);
    expect(await db.select().from(comments).where(eq(comments.id, comment!.id))).toHaveLength(1);
  });

  it("round trips the flushed root and both source kinds and reuses an unchanged checkpoint", async () => {
    const rootId = await seedProject();
    const [root] = await db.select().from(docs).where(eq(docs.id, rootId));
    const ownerId = root!.ownerId;
    const page = randomUUID();
    const component = randomUUID();
    await db.insert(docs).values([
      { id: page, ownerId, kind: "page", parentDocId: rootId },
      { id: component, ownerId, kind: "component", parentDocId: rootId },
    ]);
    const source = new Y.Doc();
    source.getText("html").insert(0, "first");
    for (const id of [page, component]) {
      await db
        .insert(docUpdates)
        .values({ docId: id, update: Y.encodeStateAsUpdate(source), actorKind: "user" });
    }
    const { url, persistence, server } = await startServer(LONG_INTERVAL_MS);
    const { doc } = await connect(url, rootId, { cookie: editorCookie });
    doc.getMap("probe").set("title", "captured");
    await waitFor(
      () =>
        server.hocuspocus.documents.get(documentName(rootId))?.getMap("probe").has("title") ===
        true,
      "buffered edit",
    );
    const versions = new ProjectVersions(db, async (id) => {
      await persistence.flushDoc(id);
    });
    const first = await versions.captureProjectVersion(
      ownerId,
      "named",
      "First",
      undefined,
      ids.editor,
    );
    const vector = Y.encodeStateVector(source);
    source.getText("html").insert(5, " revision");
    await db
      .insert(docUpdates)
      .values({ docId: page, update: Y.encodeStateAsUpdate(source, vector), actorKind: "user" });
    const second = await versions.captureProjectVersion(ownerId, "named", "Second");
    const loaded = await versions.loadProjectVersion(ownerId, first!.id);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, loaded.root.state);
    expect(snapshot(restored)).toEqual(snapshot(doc));
    expect(loaded.sources.size).toBe(2);
    await expect(versions.loadProjectVersion(randomUUID(), first!.id)).rejects.toMatchObject({
      code: "not_found",
    });
    for (const id of [page, component]) {
      const copy = new Y.Doc();
      Y.applyUpdate(copy, loaded.sources.get(id)!);
      expect(copy.getText("html").toJSON()).toBe("first");
      copy.destroy();
    }
    const revised = await versions.loadProjectVersion(ownerId, second!.id);
    const revisedPage = new Y.Doc();
    Y.applyUpdate(revisedPage, revised.sources.get(page)!);
    expect(revisedPage.getText("html").toJSON()).toBe("first revision");
    const refs = await db.select().from(projectVersionSources);
    const forDoc = (id: string) =>
      new Set(refs.filter((ref) => ref.docId === id).map((ref) => ref.checkpointId));
    expect(forDoc(component).size).toBe(1);
    expect(forDoc(page).size).toBe(2);
  });

  async function startHolder(rootId: string, prefix: string, auto = false) {
    const keys = docFlushKeys(prefix);

    const instanceId = randomUUID();
    const connection = redis.duplicate();
    const client = new DocFlushClient(connection, prefix, 3000, (message) =>
      logs.push({ level: "warn", message }),
    );
    const versions = new ProjectVersions(db, (id) => client.flush(id));
    const holders = new DocHolders({
      redis,
      keys,
      instanceId,
      heldDocs: () => [rootId],
      heartbeatMs: 5000,
      ttlMs: 15000,
      holderTtlMs: 75000,
      failClosedAfterMs: 7500,
      onLost: () => {
        throw new Error("holder lease lost");
      },
      log: (entry) => logs.push(entry),
    });
    await holders.start();
    lockHandles.push(holders);
    const automatic = auto
      ? new AutomaticVersions({
          redis: connection,
          prefix,
          intervalMs: 800,
          idleGapMs: 260,
          capture: (id) => versions.captureProjectVersion(id, "auto"),
          onError: (error) => logs.push({ level: "error", message: String(error) }),
        })
      : null;
    if (automatic) lockHandles.push(automatic);
    const result = await startServer(
      LONG_INTERVAL_MS,
      {},
      [holders.extension, ...(automatic ? [automatic.extension] : [])],
      ACCESS_EVENTS_CHANNEL,
    );
    const subscriber = redis.duplicate();
    const stop = await startDocFlushResponder({
      subscriber,
      publisher: redis,
      keys,
      instanceId,
      flush: (id) => result.persistence.flushDoc(id),
      log: (entry) => logs.push(entry),
    });
    const stopRestore = await startRestoreResponder(redis, subscriber, prefix, instanceId, {
      db,
      versions,
      server: result.server.hocuspocus,
      locks: result.registry,
    });
    lockHandles.push({
      stop: async () => {
        await stopRestore();
        await stop();
        await subscriber.quit();
      },
    });
    lockHandles.push({
      stop: async () => {
        await client.close();
        await connection.quit();
      },
    });
    return { ...result, versions, instanceId, client, subscriber };
  }

  it("restores once across two holders and includes both buffers in the safety copy", async () => {
    const rootId = await seedProject(),
      prefix = randomUUID();
    const [root] = await db.select().from(docs).where(eq(docs.id, rootId));
    const projectId = root!.ownerId;
    const a = await startHolder(rootId, prefix),
      b = await startHolder(rootId, prefix);
    const left = await connect(a.url, rootId, { cookie: editorCookie }),
      right = await connect(b.url, rootId, { cookie: editorCookie });
    const version = await a.versions.captureProjectVersion(
      projectId,
      "named",
      "Review",
      undefined,
      ids.editor,
    );
    left.doc.getMap("probe").set("left", 1);
    right.doc.getMap("probe").set("right", 2);
    await waitFor(
      () => !!a.persistence.pendingByDoc()[rootId] && !!b.persistence.pendingByDoc()[rootId],
      "both buffers",
    );
    const keys = restoreKeys(prefix);
    const job = { projectId, versionId: version!.id, userId: ids.editor, requestId: randomUUID() };
    const holders = await a.client.holders(rootId);
    expect(holders).toEqual(new Set([a.instanceId, b.instanceId]));
    await redis.set(keys.reply(job), "queued", "EX", 30);
    for (const id of holders) await redis.publish(keys.worker(id), JSON.stringify(job));
    await waitFor(
      async () => !!(await redis.get(keys.reply(job)))?.includes('"ok"'),
      "restore result",
    );
    const reply = JSON.parse((await redis.get(keys.reply(job)))!) as { safetyId: string };
    const copy = new Y.Doc();
    Y.applyUpdate(
      copy,
      (await a.versions.loadProjectVersion(projectId, reply.safetyId)).root.state,
    );
    expect(copy.getMap("probe").toJSON()).toEqual({ left: 1, right: 2 });
    await waitFor(
      () => [left, right].every((c) => c.doc.getMap("probe").size === 0),
      "convergence",
    );
    expect(
      await db.select().from(projectVersions).where(eq(projectVersions.projectId, projectId)),
    ).toHaveLength(2);
    expect(await redis.ttl(keys.reply(job))).toBeGreaterThan(120);
  });

  it("refreshes the second holder and revokes its agent only after the first holder commits", async () => {
    const rootId = await seedProject();
    const [root] = await db.select().from(docs).where(eq(docs.id, rootId));
    const projectId = root!.ownerId;
    const prefix = randomUUID();
    const keys = restoreKeys(prefix);
    const a = await startHolder(rootId, prefix);
    const b = await startHolder(rootId, prefix);
    await connect(a.url, rootId, { cookie: editorCookie });
    const viewer = await connect(b.url, rootId, { cookie: viewerCookie });
    const saved = await a.versions.captureProjectVersion(
      projectId,
      "named",
      "Review",
      undefined,
      ids.editor,
    );

    const tokenId = randomUUID();
    const sessionId = randomUUID();
    const { secret, hash } = generateAgentSessionSecret();
    await db.insert(apiTokens).values({
      id: tokenId,
      userId: ids.editor,
      workspaceId: ids.workspace,
      name: "Editor",
      scopes: ["read", "write"],
      hash: hashToken(randomUUID()),
      prefix: "test",
    });
    await db.insert(agentSessions).values({
      id: sessionId,
      projectId,
      tokenId,
      clientName: "Editor",
      secretHash: hash,
    });
    const agent = await connect(b.url, rootId, {
      token: agentCollabToken({
        sessionId,
        sessionSecret: secret,
        agentToken: config.COLLAB_AGENT_TOKEN!,
      }),
    });
    const denied: string[] = [];
    agent.provider.on("authenticationFailed", ({ reason }: { reason: string }) =>
      denied.push(reason),
    );
    const restore = async (versionId: string, status: string) => {
      const job = {
        projectId,
        versionId,
        userId: ids.editor,
        requestId: randomUUID(),
        actorKind: "agent" as const,
      };
      await redis.set(keys.reply(job), "queued", "EX", 30);
      // The API dispatches to exactly one holder. B must receive only the commit.
      await redis.publish(keys.worker(a.instanceId), JSON.stringify(job));
      await waitFor(
        async () => !!(await redis.get(keys.reply(job)))?.includes(`"${status}"`),
        status,
      );
      return job;
    };
    await restore(randomUUID(), "not_found");
    expect(await redis.get(keys.latest(rootId))).toBeNull();
    agent.doc.getMap("probe").set("draft", true);
    await waitFor(() => viewer.doc.getMap("probe").has("draft"), "agent still writable");

    const job = await restore(saved!.id, "ok");
    await waitFor(() => !viewer.doc.getMap("probe").has("draft"), "remote restore");
    await waitFor(() => denied.includes("unauthenticated"), "stale agent disconnected");
    expect(viewer.provider.isSynced).toBe(true);
    expect(JSON.parse((await redis.get(keys.latest(rootId)))!)).toEqual(job);
    expect(b.persistence.pendingByDoc()).toEqual({});
  });

  it("catches up a second holder that missed the restore broadcast", async () => {
    const rootId = await seedProject();
    const [root] = await db.select().from(docs).where(eq(docs.id, rootId));
    const projectId = root!.ownerId;
    const prefix = randomUUID();
    const keys = restoreKeys(prefix);
    const a = await startHolder(rootId, prefix);
    const b = await startHolder(rootId, prefix);
    const viewer = await connect(b.url, rootId, { cookie: editorCookie });
    const saved = await a.versions.captureProjectVersion(
      projectId,
      "named",
      "Review",
      undefined,
      ids.editor,
    );
    viewer.doc.getMap("probe").set("draft", true);
    await waitFor(() => !!b.persistence.pendingByDoc()[rootId], "second holder edit");
    // Keep serving flush requests while missing the single commit notification.
    await b.subscriber.unsubscribe(keys.committed);
    const job = { projectId, versionId: saved!.id, userId: ids.editor, requestId: randomUUID() };
    await redis.set(keys.reply(job), "queued", "EX", 30);
    await redis.publish(keys.worker(a.instanceId), JSON.stringify(job));
    await waitFor(
      async () => !!(await redis.get(keys.reply(job)))?.includes('"ok"'),
      "restore result",
    );
    expect(viewer.doc.getMap("probe").has("draft")).toBe(true);
    const closed = once(b.subscriber, "end");
    b.subscriber.disconnect();
    await closed;
    await b.subscriber.connect();
    await waitFor(() => !viewer.doc.getMap("probe").has("draft"), "missed restore");
    expect(viewer.provider.isSynced).toBe(true);
  });

  it("shares continuous editing and the last disconnect across two servers", async () => {
    const rootId = await seedProject();
    const [root] = await db.select().from(docs).where(eq(docs.id, rootId));
    const project = root!.ownerId;
    const prefix = randomUUID();
    const start = () => startHolder(rootId, prefix, true);
    const a = await start();
    const b = await start();
    const left = await connect(a.url, rootId, { cookie: editorCookie });
    const right = await connect(b.url, rootId, { cookie: editorCookie });
    const count = async () =>
      (await db.select().from(projectVersions).where(eq(projectVersions.projectId, project)))
        .length;
    left.doc.getMap("probe").set("isolated", true);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await count()).toBe(0);
    for (let i = 0; i < 6; i++) {
      (i % 2 ? right : left).doc.getMap("probe").set("step" + i, i);
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    await waitFor(async () => (await count()) === 1, "continuous editing version");
    const [automatic] = await db
      .select()
      .from(projectVersions)
      .where(eq(projectVersions.projectId, project));
    const captured = await a.versions.loadProjectVersion(project, automatic!.id);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, captured.root.state);
    expect(copy.getMap("probe").toJSON()).toMatchObject({ isolated: true, step0: 0, step1: 1 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    disconnect(left.provider);
    right.doc.getMap("probe").set("last", true);
    await waitFor(
      () =>
        b.server.hocuspocus.documents.get(documentName(rootId))?.getMap("probe").has("last") ===
        true,
      "final edit",
    );
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(await count()).toBe(1);
    disconnect(right.provider);
    await waitFor(async () => (await count()) === 2, "last disconnect version");
    const quiet = await connect(a.url, rootId, { cookie: editorCookie });
    disconnect(quiet.provider);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(await count()).toBe(2);
    expect(
      await Promise.all([
        a.versions.captureProjectVersion(project, "auto"),
        b.versions.captureProjectVersion(project, "auto"),
      ]),
    ).toEqual([null, null]);
    const edit = new Y.Doc();
    edit.getMap("probe").set("race", true);
    await db
      .insert(docUpdates)
      .values({ docId: rootId, update: Y.encodeStateAsUpdate(edit), actorKind: "user" });
    const racing = await Promise.all([
      a.versions.captureProjectVersion(project, "auto"),
      b.versions.captureProjectVersion(project, "auto"),
    ]);
    expect(racing.filter((version) => version !== null)).toHaveLength(1);
    expect(await count()).toBe(3);
  });

  it("persists 250 quick updates in batches of 100 and flushes the remainder on disconnect", async () => {
    // The interval is far away, so only the size trigger can fire while the updates arrive: a
    // short interval could fire mid-burst on a slow machine and split the batches. The
    // time-based flush itself is covered by the batcher unit tests.
    const docId = await seedProject();
    const { server, url } = await startServer(LONG_INTERVAL_MS);
    const { doc, provider } = await connect(url, docId, { cookie: editorCookie });

    for (let i = 0; i < 250; i++) doc.getMap("probe").set(`k${i}`, i);
    const serverDoc = () => server.hocuspocus.documents.get(documentName(docId));
    await waitFor(() => serverDoc()?.getMap("probe").size === 250, "server to apply all updates");

    // Only the size-triggered batches have been written; the last 50 stay buffered.
    // (A batch is counted once its INSERT has returned, just after its rows are visible.)
    const written = () => (appended.get(docId) ?? []).reduce((sum, size) => sum + size, 0);
    await waitFor(() => written() === 200, "size-triggered batches");
    expect(await rowsOf(docId)).toHaveLength(200);
    expect(appended.get(docId)).toEqual([100, 100]);

    disconnect(provider);
    providers = [];
    await waitFor(() => written() === 250, "flush on last disconnect");
    expect(await rowsOf(docId)).toHaveLength(250);
    expect(appended.get(docId)).toEqual([100, 100, 50]);
  });

  it("flushes the buffered updates of one document on request", async () => {
    const docId = await seedProject();
    const { server, url, persistence } = await startServer(LONG_INTERVAL_MS);
    const { doc } = await connect(url, docId, { cookie: editorCookie });

    for (let i = 0; i < 5; i++) doc.getMap("probe").set(`k${i}`, i);
    const serverDoc = () => server.hocuspocus.documents.get(documentName(docId));
    await waitFor(() => serverDoc()?.getMap("probe").size === 5, "server to apply the updates");
    expect(await rowsOf(docId)).toHaveLength(0);

    expect(await persistence.flushDoc(docId)).toBe(true);
    expect(await rowsOf(docId)).toHaveLength(5);
    expect(await persistence.flushDoc(randomUUID())).toBe(false);
  });

  it("never persists an update refused on a read-only connection", async () => {
    const docId = await seedProject();
    const { server, url } = await startServer(LONG_INTERVAL_MS);
    const editor = await connect(url, docId, { cookie: editorCookie });
    const viewer = await connect(url, docId, { cookie: viewerCookie });
    const serverDoc = () => server.hocuspocus.documents.get(documentName(docId));

    editor.doc.getMap("probe").set("by", "editor");
    await waitFor(() => viewer.doc.getMap("probe").get("by") === "editor", "editor update");

    // Messages on one connection are processed in order: once the awareness update that follows
    // the viewer's write has reached the server, the write has been handled (and refused).
    viewer.doc.getMap("probe").set("viewer", "refused");
    viewer.provider.setAwarenessField("marker", "after-write");
    await waitFor(
      () =>
        [...(serverDoc()?.awareness.getStates().values() ?? [])].some(
          (state) => (state as { marker?: string }).marker === "after-write",
        ),
      "viewer awareness",
    );
    expect(serverDoc()?.getMap("probe").get("viewer")).toBeUndefined();

    // Unloading the document flushes everything that was buffered.
    disconnect(viewer.provider);
    disconnect(editor.provider);
    providers = [];
    await waitFor(() => server.hocuspocus.documents.size === 0, "document unload");
    expect(appended.get(docId)).toEqual([1]);
    expect((await rowsOf(docId)).map(({ actorId, actorKind }) => ({ actorId, actorKind }))).toEqual(
      [{ actorId: ids.editor, actorKind: "user" }],
    );
  });

  describe("during a database outage", () => {
    const LIMIT = 5;
    const probeKeys = (doc: Y.Doc) => [...doc.getMap("probe").keys()].sort();
    const expectedKeys = Array.from({ length: 20 }, (_, i) => `k${i}`).sort();

    /** Opens a document, then edits it 20 times, one update each, while Postgres is down. */
    async function fillDuringOutage() {
      const docId = await seedProject();
      const started = await startServer(50, { docLimit: { updates: LIMIT, bytes: 1024 * 1024 } });
      const editor = await connect(started.url, docId, { cookie: editorCookie });
      const messages = editor.saves;
      databaseDown = true;
      for (let i = 0; i < 20; i++) editor.doc.getMap("probe").set(`k${i}`, i);
      await waitFor(() => messages.some(({ accepting }) => !accepting), "refusal");
      // Every update has been answered: applied or refused, none is waiting on the server.
      const serverDoc = () => started.server.hocuspocus.documents.get(documentName(docId));
      await waitFor(
        () => editor.provider.unsyncedChanges === 20 - (serverDoc()?.getMap("probe").size ?? 0),
        "answers to every update",
      );
      return { ...started, docId, editor, messages, serverDoc };
    }

    it("keeps the buffer within its limit and tells clients the document is not saved", async () => {
      const { persistence, url, docId, editor, messages, serverDoc } = await fillDuringOutage();

      // The buffer stopped at the limit; later updates were refused, not buffered.
      expect(persistence.pendingByDoc()).toEqual({ [docId]: LIMIT });
      expect(serverDoc()?.getMap("probe").size).toBe(LIMIT);
      expect(persistence.accepts(documentName(docId))).toBe(false);
      // The client kept every edit and knows it is neither saved nor accepted.
      expect(probeKeys(editor.doc)).toEqual(expectedKeys);
      expect(editor.provider.hasUnsyncedChanges).toBe(true);
      expect(messages[0]).toEqual({ type: "persistence", saved: true, accepting: true });
      expect(messages).toContainEqual({ type: "persistence", saved: false, accepting: true });
      expect(messages.at(-1)).toEqual({ type: "persistence", saved: false, accepting: false });

      // A client opening the document meanwhile is told at once, and its edits are refused too.
      const late = await connect(url, docId, { cookie: editorCookie });
      // (Told again with each update it sends: its sync answer is refused on arrival too.)
      expect(late.saves[0]).toEqual({ type: "persistence", saved: false, accepting: false });
      expect(late.saves.every(({ accepting }) => !accepting)).toBe(true);
      expect(late.doc.getMap("probe").size).toBe(LIMIT);
      late.doc.getMap("probe").set("late", true);
      await new Promise((r) => setTimeout(r, 100));
      expect(serverDoc()?.getMap("probe").has("late")).toBe(false);
      expect(persistence.pendingByDoc()).toEqual({ [docId]: LIMIT });
      expect(late.provider.hasUnsyncedChanges).toBe(true);

      databaseDown = false;
      await waitFor(() => persistence.accepts(documentName(docId)), "recovery");
      expect(logs).toContainEqual(
        expect.objectContaining({ level: "warn", docId, pending: LIMIT }),
      );
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: "error",
          message: "Persisting document updates failed, retrying",
        }),
      );
      logs.length = 0;
    });

    it("persists every accepted update once Postgres is back and reports the document saved", async () => {
      const { persistence, docId, editor, messages, serverDoc } = await fillDuringOutage();
      expect(await rowsOf(docId)).toHaveLength(0);

      databaseDown = false;
      // The buffer drains, the server accepts again and the client sends what it kept.
      await waitFor(() => serverDoc()?.getMap("probe").size === 20, "resent edits");
      // Confirmed edits: the client has also been told they are not saved yet (sent before).
      await waitFor(() => !editor.provider.hasUnsyncedChanges, "resent edits confirmed");
      await waitFor(
        () => messages.at(-1)?.saved === true && messages.at(-1)?.accepting === true,
        "saved again",
      );
      expect(persistence.pendingByDoc()).toEqual({});
      expect(persistence.bufferedBytes()).toBe(0);

      // Postgres holds every edit: a document rebuilt from it has all of them.
      const stored = await createDocStore(db).load(docId);
      if (stored === null) throw new Error("document row missing");
      const rebuilt = new Y.Doc();
      hydrate(rebuilt, stored);
      expect(probeKeys(rebuilt)).toEqual(expectedKeys);
      // The first LIMIT updates were written as buffered, the resent ones after them.
      expect((await rowsOf(docId)).length).toBeGreaterThan(LIMIT);
      logs.length = 0;
    });

    it("never buffers more bytes than the budget of all documents", async () => {
      const busyId = await seedProject();
      const quietId = await seedProject();
      const budget = 300;
      const { url, persistence, server } = await startServer(50, { maxBufferedBytes: budget });
      const busy = await connect(url, busyId, { cookie: editorCookie });
      const quiet = await connect(url, quietId, { cookie: editorCookie });
      const quietMessages = quiet.saves;
      databaseDown = true;

      // About 120 bytes each: the third would pass the budget and is refused before it is applied.
      for (let i = 0; i < 3; i++) busy.doc.getMap("probe").set(`filler${i}`, "x".repeat(100));
      await waitFor(() => !persistence.accepts(documentName(quietId)), "budget exhausted");
      expect(persistence.pendingByDoc()).toEqual({ [busyId]: 2 });
      expect(persistence.bufferedBytes()).toBeLessThanOrEqual(budget);
      await waitFor(() => quietMessages.at(-1)?.accepting === false, "quiet client told");
      quiet.doc.getMap("probe").set("refused", true);
      await new Promise((r) => setTimeout(r, 100));
      const quietDoc = server.hocuspocus.documents.get(documentName(quietId));
      expect(quietDoc?.getMap("probe").has("refused")).toBe(false);
      expect(persistence.bufferedBytes()).toBeLessThanOrEqual(budget);

      databaseDown = false;
      await waitFor(() => quietDoc?.getMap("probe").get("refused") === true, "quiet edit resent");
      await waitFor(() => quietMessages.at(-1)?.saved === true, "quiet edit saved");
      const busyDoc = server.hocuspocus.documents.get(documentName(busyId));
      await waitFor(() => busyDoc?.getMap("probe").size === 3, "busy edit resent");
      expect(logs).toContainEqual(expect.objectContaining({ level: "warn", limit: budget }));
      logs.length = 0;
    });

    it("refuses an update that waited in the hooks while the buffer filled", async () => {
      const docId = await seedProject();
      // Holds the next client update before it is applied, like a slow access re-validation.
      let holdNext = false;
      let release = () => undefined as void;
      const released = new Promise<void>((resolveRelease) => {
        release = resolveRelease;
      });
      let held = false;
      const slow: Extension<ConnectionContext> = {
        extensionName: "slow-revalidation",
        async beforeSync({ type }) {
          if (!holdNext || type !== 2) return;
          holdNext = false;
          held = true;
          await released;
        },
      };
      const { url, persistence, serverDoc } = await (async () => {
        const started = await startServer(
          50,
          { docLimit: { updates: LIMIT, bytes: 1024 * 1024 } },
          [slow],
        );
        return {
          ...started,
          serverDoc: () => started.server.hocuspocus.documents.get(documentName(docId)),
        };
      })();
      const writer = await connect(url, docId, { cookie: editorCookie });
      const waiting = await connect(url, docId, { cookie: editorCookie });
      databaseDown = true;

      holdNext = true;
      waiting.doc.getMap("probe").set("waited", true);
      await waitFor(() => held, "update held");
      for (let i = 0; i < 10; i++) writer.doc.getMap("probe").set(`k${i}`, i);
      await waitFor(() => !persistence.accepts(documentName(docId)), "buffer full");
      expect(persistence.pendingByDoc()).toEqual({ [docId]: LIMIT });

      release();
      await waitFor(() => waiting.saves.at(-1)?.accepting === false, "waiting client told");
      await new Promise((r) => setTimeout(r, 100));
      expect(serverDoc()?.getMap("probe").has("waited")).toBe(false);
      expect(writer.doc.getMap("probe").has("waited")).toBe(false);
      expect(persistence.pendingByDoc()).toEqual({ [docId]: LIMIT });
      expect(waiting.doc.getMap("probe").get("waited")).toBe(true);

      databaseDown = false;
      await waitFor(() => serverDoc()?.getMap("probe").get("waited") === true, "edit resent");
      await waitFor(() => serverDoc()?.getMap("probe").size === 11, "every edit resent");
      logs.length = 0;
    });

    it("answers an update arriving before authentication with the state first", async () => {
      const { persistence, url, docId } = await fillDuringOutage();
      const name = documentName(docId);
      const peer = new Y.Doc();
      peer.getMap("probe").set("early", true);
      const update = new OutgoingMessage(name)
        .createSyncMessage()
        .writeUpdate(Y.encodeStateAsUpdate(peer))
        .toUint8Array();
      // No authentication message: the update arrives first.
      const socket = new WebSocket(url, { headers: { cookie: editorCookie } });
      const received: Uint8Array[] = [];
      socket.on("message", (data: Buffer) => received.push(new Uint8Array(data)));
      await new Promise((resolveOpen) => socket.once("open", resolveOpen));
      socket.send(update);
      await waitFor(() => received.length >= 2, "refusal");
      socket.close();

      const [state, status] = received.map((data) => {
        const message = new IncomingMessage(data);
        expect(message.readVarString()).toBe(name);
        return message;
      });
      expect(state?.readVarUint()).toBe(MessageType.Stateless);
      expect(JSON.parse(state?.readVarString() ?? "")).toEqual({
        type: "persistence",
        saved: false,
        accepting: false,
      });
      expect(status?.readVarUint()).toBe(MessageType.SyncStatus);
      expect(status?.readVarUint()).toBe(0);
      expect(persistence.pendingByDoc()).toEqual({ [docId]: LIMIT });

      databaseDown = false;
      await waitFor(() => persistence.accepts(name), "recovery");
      logs.length = 0;
    });

    it("lets a client reconnect during the outage and saves its edits once Postgres is back", async () => {
      const { persistence, url, docId, editor, serverDoc } = await fillDuringOutage();
      // The document stays loaded: a reader keeps it open while the editor reconnects.
      const reader = await connect(url, docId, { cookie: viewerCookie });

      // The editor leaves with unsaved and refused edits, edits offline, and comes back.
      const doc = editor.doc;
      disconnect(editor.provider);
      doc.getMap("probe").set("offline", true);
      const back = await (async () => {
        const provider = new HocuspocusProvider({
          websocketProvider: new HocuspocusProviderWebsocket({
            url,
            WebSocketPolyfill: class extends WebSocket {
              constructor(address: string) {
                super(address, { headers: { cookie: editorCookie } });
              }
            },
          }),
          name: documentName(docId),
          document: doc,
        });
        providers.push(provider);
        const saves: CollabPersistenceMessage[] = [];
        provider.on("stateless", ({ payload }: { payload: string }) => {
          const parsed = CollabPersistenceMessage.safeParse(JSON.parse(payload));
          if (!parsed.success) return;
          const message = parsed.data;
          const resumed = saves.at(-1)?.accepting === false && message.accepting;
          saves.push(message);
          if (resumed) provider.forceSync();
        });
        provider.attach();
        await waitFor(() => provider.isSynced, "reconnection");
        return { provider, saves };
      })();
      // Told at once that nothing more is accepted; what it sent again is refused, not lost.
      expect(back.saves[0]).toEqual({ type: "persistence", saved: false, accepting: false });
      await new Promise((r) => setTimeout(r, 100));
      expect(serverDoc()?.getMap("probe").has("offline")).toBe(false);
      expect(persistence.pendingByDoc()).toEqual({ [docId]: LIMIT });
      expect(back.provider.hasUnsyncedChanges).toBe(true);

      databaseDown = false;
      await waitFor(() => serverDoc()?.getMap("probe").size === 21, "edits resent");
      // Confirmed edits: the client has also been told they are not saved yet (sent before).
      await waitFor(() => !back.provider.hasUnsyncedChanges, "resent edits confirmed");
      await waitFor(
        () => back.saves.at(-1)?.saved === true && back.saves.at(-1)?.accepting === true,
        "saved again",
      );
      expect(reader.doc.getMap("probe").get("offline")).toBe(true);
      const stored = await createDocStore(db).load(docId);
      if (stored === null) throw new Error("document row missing");
      const rebuilt = new Y.Doc();
      hydrate(rebuilt, stored);
      expect(probeKeys(rebuilt)).toEqual([...expectedKeys, "offline"].sort());
      logs.length = 0;
    });
  });

  it("attributes every row to the actor of its connection", async () => {
    const docId = await seedProject();
    const { url } = await startServer(LONG_INTERVAL_MS);
    const editor = await connect(url, docId, { cookie: editorCookie });
    const service = await connect(url, docId, { token: SERVICE_TOKEN });

    editor.doc.getMap("probe").set("by", "editor");
    await waitFor(() => service.doc.getMap("probe").get("by") === "editor", "editor update");
    service.doc.getMap("probe").set("by", "service");
    await waitFor(() => editor.doc.getMap("probe").get("by") === "service", "service update");
    editor.doc.getMap("probe").set("again", "editor");
    await waitFor(() => service.doc.getMap("probe").get("again") === "editor", "editor update 2");

    // The last disconnect flushes the buffer (the interval is far away).
    disconnect(editor.provider);
    disconnect(service.provider);
    await waitFor(async () => (await rowsOf(docId)).length === 3, "flush on last disconnect");
    expect((await rowsOf(docId)).map(({ actorId, actorKind }) => ({ actorId, actorKind }))).toEqual(
      [
        { actorId: ids.editor, actorKind: "user" },
        { actorId: null, actorKind: "agent" },
        { actorId: ids.editor, actorKind: "user" },
      ],
    );
  });

  it("yields the same document after a server restart", async () => {
    const docId = await seedProject();
    const first = await startServer(LONG_INTERVAL_MS);
    const before = await connect(first.url, docId, { cookie: editorCookie });
    before.doc.getMap("probe").set("title", "Hello");
    before.doc.getMap("boards").set("b1", "board");
    before.doc.getMap("probe").delete("title");
    before.doc.getMap("probe").set("count", 3);
    const serverDoc = () => first.server.hocuspocus.documents.get(documentName(docId));
    await waitFor(() => serverDoc()?.getMap("probe").get("count") === 3, "server to apply");
    const expected = snapshot(before.doc);
    const expectedVector = Y.encodeStateVector(before.doc);

    // Shutdown with the client still connected must flush before the process would exit.
    await first.server.close();
    servers = servers.filter((server) => server !== first.server);
    disconnect(before.provider);
    const persisted = (await rowsOf(docId)).length;
    expect(persisted).toBe(4);

    const second = await startServer(LONG_INTERVAL_MS);
    const after = await connect(second.url, docId, { cookie: editorCookie });
    expect(snapshot(after.doc)).toEqual(expected);
    expect(Y.encodeStateVector(after.doc)).toEqual(expectedVector);

    // Loading does not write the loaded state back.
    disconnect(after.provider);
    await second.server.close();
    servers = servers.filter((server) => server !== second.server);
    expect((await rowsOf(docId)).length).toBe(persisted);
  });

  it("refuses a document stored with a newer schema and tells the client why", async () => {
    const newer = createProjectDoc(
      {
        settings: {
          breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
          defaultBreakpointId: "desktop",
          visualEditor: { writeTailwind: false },
        },
        libraryPrefix: "app",
      },
      "system",
    );
    newer.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION + 1);
    const docId = await seedProject(Y.encodeStateAsUpdate(newer), CURRENT_SCHEMA_VERSION + 1);
    const { url } = await startServer(LONG_INTERVAL_MS);

    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { cookie: editorCookie } });
      }
    }
    const reason = await new Promise<string>((resolveReason) => {
      const provider = new HocuspocusProvider({
        websocketProvider: new HocuspocusProviderWebsocket({
          url,
          WebSocketPolyfill: HeaderWebSocket,
        }),
        name: documentName(docId),
        document: new Y.Doc(),
        onAuthenticationFailed: ({ reason: denied }) => resolveReason(denied),
      });
      providers.push(provider);
      provider.attach();
    });
    expect(reason).toBe("schema_unsupported");
    expect(logs).toMatchObject([
      { level: "error", message: "Loading document failed", docId, reason: "schema_unsupported" },
    ]);
    logs.length = 0;
  });

  it("migrates a document with an older schema version on load, once", async () => {
    const legacy = new Y.Doc();
    legacy.getMap("meta").set("name", "Legacy");
    const docId = await seedProject(Y.encodeStateAsUpdate(legacy), 0);

    const { url } = await startServer(LONG_INTERVAL_MS);
    const first = await connect(url, docId, { cookie: editorCookie });
    expect(first.doc.getMap("meta").get("schemaVersion")).toBe(CURRENT_SCHEMA_VERSION);
    expect(first.doc.getMap("meta").get("name")).toBe("Legacy");
    expect(first.doc.getMap("meta").get("settings")).toBeDefined();
    expect(first.doc.getMap("library").get("prefix")).toBe("app");

    const [row] = await db
      .select({ schemaVersion: docs.schemaVersion })
      .from(docs)
      .where(eq(docs.id, docId));
    expect(row?.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    const migrationRows = await rowsOf(docId);
    expect(migrationRows.map(({ actorId, actorKind }) => ({ actorId, actorKind }))).toEqual([
      { actorId: null, actorKind: "agent" },
    ]);
    const expected = snapshot(first.doc);

    // After the document is unloaded, a reload replays the persisted migration without rerunning it.
    disconnect(first.provider);
    providers = [];
    await waitFor(() => servers[0]?.hocuspocus.documents.size === 0, "document unload");
    const second = await connect(url, docId, { cookie: editorCookie });
    expect(snapshot(second.doc)).toEqual(expected);
    expect(await rowsOf(docId)).toEqual(migrationRows);
  });

  it("rejects a peer update that changes the schema version and reopens the project", async () => {
    const docId = await seedProject();
    const first = await startServer(LONG_INTERVAL_MS);
    const name = documentName(docId);
    const serverDoc = () => first.server.hocuspocus.documents.get(name);
    const attacker = await connect(first.url, docId, { cookie: editorCookie });
    const peer = await connect(first.url, docId, { cookie: editorCookie });
    expect(serverDoc()?.getConnectionsCount()).toBe(2);

    const denial = new Promise<string>((resolveDenial) => {
      attacker.provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
        resolveDenial(reason);
      });
    });
    attacker.doc.getMap("meta").set("schemaVersion", 999);
    // The update is refused whole, the client is told why and its document connection is closed.
    expect(await denial).toBe("schema_version_readonly");
    await waitFor(() => serverDoc()?.getConnectionsCount() === 1, "attacker cut off");
    disconnect(attacker.provider);
    expect(serverDoc()?.getMap("meta").get("schemaVersion")).toBe(CURRENT_SCHEMA_VERSION);

    // Other edits keep flowing; the peer never saw the bogus version.
    peer.doc.getMap("probe").set("after", true);
    await waitFor(() => serverDoc()?.getMap("probe").get("after") === true, "peer edit");
    expect(peer.doc.getMap("meta").get("schemaVersion")).toBe(CURRENT_SCHEMA_VERSION);

    disconnect(peer.provider);
    providers = [];
    await first.server.close();
    servers = [];
    const second = await startServer(LONG_INTERVAL_MS);
    const reopened = await connect(second.url, docId, { cookie: editorCookie });
    expect(canOpen(reopened.doc)).toBe(true);
    expect(reopened.doc.getMap("meta").get("schemaVersion")).toBe(CURRENT_SCHEMA_VERSION);
    expect(reopened.doc.getMap("probe").get("after")).toBe(true);
  });

  it("opens a document whose stored state claims a version the server never recorded", async () => {
    const tampered = createProjectDoc(
      {
        settings: {
          breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
          defaultBreakpointId: "desktop",
          visualEditor: { writeTailwind: false },
        },
        libraryPrefix: "app",
      },
      "system",
    );
    tampered.getMap("meta").set("schemaVersion", 999);
    const docId = await seedProject(Y.encodeStateAsUpdate(tampered), CURRENT_SCHEMA_VERSION);
    const { url } = await startServer(LONG_INTERVAL_MS);
    const client = await connect(url, docId, { cookie: editorCookie });
    expect(canOpen(client.doc)).toBe(true);
    expect(client.doc.getMap("meta").get("schemaVersion")).toBe(CURRENT_SCHEMA_VERSION);
    // The correction is persisted as a system update.
    expect((await rowsOf(docId)).map(({ actorKind }) => actorKind)).toEqual(["agent"]);
  });
});
