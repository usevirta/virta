import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { canOpen, createProjectDoc, CURRENT_SCHEMA_VERSION, documentName } from "@virta/schema";
import {
  createDb,
  docCheckpoints,
  docs,
  docUpdates,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { createSession } from "@virta/schema/session";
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
import { createDocStore, createPersistence, type LogEntry, type Persistence } from ".";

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

  const ids = {
    editor: randomUUID(),
    viewer: randomUUID(),
    workspace: randomUUID(),
  };

  async function startServer(
    flushIntervalMs: number,
  ): Promise<{ server: CollabServer; url: string; persistence: Persistence }> {
    const store = createDocStore(db);
    const persistence = createPersistence({
      db,
      store: {
        ...store,
        append: async (docId, updates) => {
          await store.append(docId, updates);
          appended.set(docId, [...(appended.get(docId) ?? []), updates.length]);
        },
      },
      flushIntervalMs,
      flushMaxUpdates: 100,
      retry: { initialDelayMs: 50, maxDelayMs: 200 },
      log: (entry) => logs.push(entry),
    });
    const testLocks = await startTestLocks(redis);
    lockHandles.push(testLocks);
    const testAccess = await startTestAccess(redis, { config, db, locks: testLocks.locks });
    lockHandles.push(testAccess);
    const server = createCollabServer({
      config,
      db,
      redis,
      locks: testLocks.locks,
      access: testAccess.access,
      extensions: [persistence],
    });
    servers.push(server);
    const { port } = await server.listen(0, "127.0.0.1");
    return { server, url: `ws://127.0.0.1:${port}`, persistence };
  }

  async function connect(
    url: string,
    docId: string,
    auth: { cookie: string } | { token: string },
  ): Promise<{ provider: HocuspocusProvider; doc: Y.Doc }> {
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
    provider.attach();
    await waitFor(() => provider.isSynced, "initial sync");
    return { provider, doc };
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
    });
    const sessionOptions = {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    };
    editorCookie = `virta_session=${await createSession(redis, ids.editor, sessionOptions)}`;
    viewerCookie = `virta_session=${await createSession(redis, ids.viewer, sessionOptions)}`;
  });

  afterEach(async () => {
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
    await waitFor(async () => (await rowsOf(docId)).length === 200, "size-triggered batches");
    expect(appended.get(docId)).toEqual([100, 100]);

    disconnect(provider);
    providers = [];
    await waitFor(async () => (await rowsOf(docId)).length === 250, "flush on last disconnect");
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
