import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider";
import {
  CollabAccessMessage,
  componentSourceDoc,
  componentSourceDocId,
  createComponentSourceDoc,
  createPageSourceDoc,
  createProjectDoc,
  CURRENT_SCHEMA_VERSION,
  documentName,
  pageSourceDoc,
} from "@virta/schema";
import {
  createDb,
  docCheckpoints,
  docs,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import {
  LOCK_EXPIRY_INDEX,
  LockRegistry,
  startLockSweeper,
  type LockActor,
} from "@virta/schema/lock-registry";
import { createSession } from "@virta/schema/session";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { loadConfig, type Config } from "./config";
import { LockEnforcement, type LockReader } from "./lock-enforcement";
import { createCollabServer, type CollabServer } from "./server";
import { startTestAccess } from "./testing/test-access";
import type { ConnectionContext } from "./auth";

const root = resolve(import.meta.dirname, "../../..");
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
  url.pathname = "/10";
  return url.toString();
})();
// Pub/sub channels are global across Redis databases: keep this run's events private.
const channel = `lock-events-test-${randomUUID()}`;
const SHORT_TTL_SECONDS = 0.4;
/** How late a slow lease read reaches Redis after it was issued. */
const SEND_DELAY_MS = 20;

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

type Client = {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  socket: HocuspocusProviderWebsocket;
  access: CollabAccessMessage[];
};

describe("lock enforcement on page and component sources", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const subscriber = redis.duplicate();
  const registry = new LockRegistry(redis, { channel });
  const shortRegistry = new LockRegistry(redis, { channel, ttlSeconds: SHORT_TTL_SECONDS });
  let db: Db;
  let config: Config;
  let locks: LockEnforcement;
  let testAccess: Awaited<ReturnType<typeof startTestAccess>>;
  let server: CollabServer;
  let url = "";
  let stopSweeper: () => void = () => undefined;
  let sockets: HocuspocusProviderWebsocket[] = [];
  /** Source subdocument connections established per user: a reconnect would add one. */
  const connects = new Map<string, number>();
  /** Messages the server finished handling per user and document. */
  const handled = new Map<string, number>();
  const cookies = { alice: "", bob: "" };
  let projectDocId = "";
  let pageDocId = "";
  let componentDocId = "";

  const ids = {
    alice: randomUUID(),
    bob: randomUUID(),
    workspace: randomUUID(),
    project: randomUUID(),
  };
  const actor = (who: "alice" | "bob"): LockActor => ({
    actorId: ids[who],
    actorKind: "user",
    actorName: who === "alice" ? "Alice" : "Bob",
  });

  const userOf = (context: ConnectionContext) =>
    context.actor.kind === "user" ? context.actor.userId : "service";
  const handledBy = (who: "alice" | "bob", docId: string) =>
    handled.get(`${ids[who]}:${documentName(docId)}`) ?? 0;
  const serverText = () =>
    server.hocuspocus.documents.get(documentName(pageDocId))?.getText("html").toJSON() ?? "";
  const serverTemplate = () =>
    server.hocuspocus.documents.get(documentName(componentDocId))?.getText("template").toJSON() ??
    "";

  async function open(who: "alice" | "bob", docId: string): Promise<Client> {
    const cookie = cookies[who];
    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { cookie } });
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: HeaderWebSocket });
    sockets.push(socket);
    const doc = new Y.Doc();
    const access: CollabAccessMessage[] = [];
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: documentName(docId),
      document: doc,
    });
    provider.on("stateless", ({ payload }: { payload: string }) => {
      access.push(CollabAccessMessage.parse(JSON.parse(payload)));
    });
    provider.attach();
    await waitFor(() => provider.isSynced, `sync of ${who}`);
    return { doc, provider, socket, access };
  }

  /** Writes to the page html and waits until the server has handled that message. */
  async function write(who: "alice" | "bob", client: Client, text: string) {
    // Let earlier traffic (sync, awareness) settle so the next handled message is this write.
    await new Promise((r) => setTimeout(r, 50));
    const before = handledBy(who, pageDocId);
    pageSourceDoc(client.doc).text("html").insert(0, text);
    await waitFor(() => handledBy(who, pageDocId) > before, `${who}'s write handled`);
  }

  /** Writes to the component template and waits until the server has handled that message. */
  async function writeTemplate(who: "alice" | "bob", client: Client, text: string) {
    await new Promise((r) => setTimeout(r, 50));
    const before = handledBy(who, componentDocId);
    componentSourceDoc(client.doc).text("template").insert(0, text);
    await waitFor(() => handledBy(who, componentDocId) > before, `${who}'s template write handled`);
  }

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();

    await db.insert(users).values([
      { id: ids.alice, email: `alice-${ids.alice}@example.com`, name: "Alice" },
      { id: ids.bob, email: `bob-${ids.bob}@example.com`, name: "Bob" },
    ]);
    await db
      .insert(workspaces)
      .values({ id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` });
    await db.insert(workspaceMembers).values([
      { workspaceId: ids.workspace, userId: ids.alice, role: "editor" },
      { workspaceId: ids.workspace, userId: ids.bob, role: "editor" },
    ]);
    await db.insert(projects).values({
      id: ids.project,
      workspaceId: ids.workspace,
      name: "Site",
      slug: "site",
      createdBy: ids.alice,
    });
    const project = createProjectDoc(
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
    const [projectRow] = await db
      .insert(docs)
      .values({ kind: "project", ownerId: ids.project, schemaVersion: CURRENT_SCHEMA_VERSION })
      .returning({ id: docs.id });
    if (!projectRow) throw new Error("project doc insert returned no row");
    projectDocId = projectRow.id;
    await db.insert(docCheckpoints).values({
      docId: projectDocId,
      state: Y.encodeStateAsUpdate(project),
      uptoUpdateId: 0n,
    });
    const [pageRow] = await db
      .insert(docs)
      .values({ kind: "page", ownerId: ids.project, parentDocId: projectDocId })
      .returning({ id: docs.id });
    if (!pageRow) throw new Error("page doc insert returned no row");
    pageDocId = pageRow.id;
    await db.insert(docCheckpoints).values({
      docId: pageDocId,
      state: Y.encodeStateAsUpdate(createPageSourceDoc({ html: "<main></main>" }, "system")),
      uptoUpdateId: 0n,
    });
    const [componentRow] = await db
      .insert(docs)
      .values({
        // The API creates a component source with the id derived from the component id.
        id: componentSourceDocId(projectDocId, "comp00000001"),
        kind: "component",
        ownerId: ids.project,
        parentDocId: projectDocId,
      })
      .returning({ id: docs.id });
    if (!componentRow) throw new Error("component doc insert returned no row");
    componentDocId = componentRow.id;
    await db.insert(docCheckpoints).values({
      docId: componentDocId,
      state: Y.encodeStateAsUpdate(
        createComponentSourceDoc({ template: "<button><slot></slot></button>" }, "system"),
      ),
      uptoUpdateId: 0n,
    });

    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      WEB_URL: "http://localhost:5180",
      SESSION_COOKIE_SECURE: "false",
    });
    const lifetime = {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    };
    cookies.alice = `virta_session=${await createSession(redis, ids.alice, lifetime)}`;
    cookies.bob = `virta_session=${await createSession(redis, ids.bob, lifetime)}`;
  });

  // A fresh page document per test (released locks, no edits carried over).
  afterEach(async () => {
    stopSweeper();
    stopSweeper = () => undefined;
    for (const socket of sockets) socket.destroy();
    sockets = [];
    await server.close();
    await testAccess.stop();
    await locks.stop();
    connects.clear();
    handled.clear();
    await registry.forceRelease(ids.project, pageDocId, "test");
    await registry.forceRelease(ids.project, componentDocId, "test");
  });

  async function startServer(reader: LockReader = registry) {
    // Leases here last 0.4 s: read them often enough to see renewals before they end.
    locks = new LockEnforcement({
      registry: reader,
      subscriber,
      channel,
      log: () => undefined,
      minRefreshMs: 50,
    });
    await locks.start();
    testAccess = await startTestAccess(redis, { config, db, locks });
    server = createCollabServer({
      config,
      db,
      redis,
      locks,
      access: testAccess.access,
      extensions: [
        {
          connected: ({ context }) => {
            const user = userOf(context);
            connects.set(user, (connects.get(user) ?? 0) + 1);
            return Promise.resolve();
          },
          afterHandleMessage: ({ context, documentName: name }) => {
            const key = `${userOf(context)}:${name}`;
            handled.set(key, (handled.get(key) ?? 0) + 1);
            return Promise.resolve();
          },
        },
      ],
    });
    const { port } = await server.listen(0, "127.0.0.1");
    url = `ws://127.0.0.1:${port}`;
  }

  afterAll(async () => {
    await db.$client.end();
    await redis.flushdb();
    subscriber.disconnect();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("applies only the holder's writes and streams them to read-only clients", async () => {
    await startServer();
    await registry.acquire(ids.project, pageDocId, actor("alice"));
    const a = await open("alice", pageDocId);
    const b = await open("bob", pageDocId);
    expect(a.provider.authorizedScope).toBe("read-write");
    expect(b.provider.authorizedScope).toBe("readonly");

    await write("alice", a, "<h1>A</h1>");
    expect(serverText()).toContain("<h1>A</h1>");
    await waitFor(
      () => pageSourceDoc(b.doc).get("html").includes("<h1>A</h1>"),
      "Bob sees Alice's change",
    );

    await write("bob", b, "<h2>B</h2>");
    expect(serverText()).not.toContain("<h2>B</h2>");
    expect(b.provider.hasUnsyncedChanges).toBe(true);
    await write("alice", a, "<p>again</p>");
    await waitFor(
      () => pageSourceDoc(b.doc).get("html").includes("<p>again</p>"),
      "Bob keeps receiving updates",
    );
    expect(pageSourceDoc(a.doc).get("html")).not.toContain("<h2>B</h2>");
  });

  it("keeps Alice's offline version out of sync until she chooses it with a new lease", async () => {
    await startServer();
    // Load the browser provider at runtime to keep DOM types out of the server build.
    type Replica = {
      readonly doc: Y.Doc;
      getSnapshot: () => { status: string; readOnly: boolean; openable: boolean | null };
    };
    type ClientConnection = {
      openSubdoc: (id: string) => Replica;
      drafts: { getSnapshot: () => { update: Uint8Array }[] };
      destroy: () => void;
    };
    const { createCollabConnection } = await vi.importActual<{
      createCollabConnection: (
        url: string,
        id: string,
        options: { WebSocketPolyfill: new (address: string) => WebSocket },
      ) => ClientConnection;
    }>("../../web/src/collab/provider.ts");
    const { replaceSources } = await vi.importActual<{
      replaceSources: (
        doc: Y.Doc,
        value: ReturnType<ReturnType<typeof pageSourceDoc>["toJSON"]>,
      ) => void;
    }>("../../web/src/collab/page-branches.ts");
    const socketsOfAlice: WebSocket[] = [];
    class AliceSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { cookie: cookies.alice } });
        socketsOfAlice.push(this);
      }
    }
    await registry.acquire(ids.project, pageDocId, actor("alice"));
    const alice = createCollabConnection(url, projectDocId, { WebSocketPolyfill: AliceSocket });
    try {
      const page = alice.openSubdoc(pageDocId);
      // This fixture has no persistence extension, so wait for initial sync, not a save notice.
      await waitFor(
        () => page.getSnapshot().openable === true && !page.getSnapshot().readOnly,
        "Alice writable",
      );
      socketsOfAlice[0]?.terminate();
      await waitFor(() => page.getSnapshot().status === "offline", "Alice offline");
      pageSourceDoc(page.doc).replace("html", "offline Alice", "user");
      await registry.forceRelease(ids.project, pageDocId, "test");
      const grant = await registry.acquire(ids.project, pageDocId, actor("bob"));
      const bob = await open("bob", pageDocId);
      await write("bob", bob, "online Bob");
      await waitFor(() => alice.drafts.getSnapshot().length === 1, "alternative version");
      await waitFor(
        () => pageSourceDoc(page.doc).get("html").includes("online Bob"),
        "shared version restored",
      );
      expect(serverText()).not.toContain("offline Alice");
      const branch = new Y.Doc();
      Y.applyUpdate(branch, alice.drafts.getSnapshot()[0]!.update);
      expect(pageSourceDoc(branch).get("html")).toBe("offline Alice");
      await registry.release(ids.project, pageDocId, ids.bob, grant.token);
      await registry.acquire(ids.project, pageDocId, actor("alice"));
      await waitFor(() => !page.getSnapshot().readOnly, "Alice holds the lock again");
      expect(serverText()).not.toContain("offline Alice");
      replaceSources(page.doc, pageSourceDoc(branch).toJSON());
      await waitFor(
        () =>
          serverText() === "offline Alice" &&
          pageSourceDoc(bob.doc).get("html") === "offline Alice",
        "Alice's chosen version",
      );
      branch.destroy();
    } finally {
      alice.destroy();
    }
  });

  it("moves write access with the lock without reconnecting", async () => {
    await startServer();
    const grant = await registry.acquire(ids.project, pageDocId, actor("alice"));
    const a = await open("alice", pageDocId);
    const b = await open("bob", pageDocId);
    await write("alice", a, "<h1>A</h1>");

    await registry.release(ids.project, pageDocId, ids.alice, grant.token);
    await registry.acquire(ids.project, pageDocId, actor("bob"));
    await waitFor(() => b.access.length > 0 && a.access.length > 0, "access messages");
    expect(a.access).toEqual([{ type: "access", readOnly: true }]);
    expect(b.access).toEqual([{ type: "access", readOnly: false }]);

    await write("bob", b, "<h2>B</h2>");
    expect(serverText()).toContain("<h2>B</h2>");
    await waitFor(
      () => pageSourceDoc(a.doc).get("html").includes("<h2>B</h2>"),
      "Alice sees Bob's change",
    );
    await write("alice", a, "<h3>late</h3>");
    expect(serverText()).not.toContain("<h3>late</h3>");

    expect(connects.get(ids.alice)).toBe(1);
    expect(connects.get(ids.bob)).toBe(1);
    expect(a.socket.status).toBe(WebSocketStatus.Connected);
    expect(b.socket.status).toBe(WebSocketStatus.Connected);
  });

  it("lets nobody write after the lock expires, before the expiry event, until a new acquire", async () => {
    // As under load: reads reach Redis late while the lease runs, so its deadline ends early, and
    // the read made in its last milliseconds is fast and still finds them.
    await startServer({
      lease: async (scopeId, objectId) => {
        const lease = await registry.lease(scopeId, objectId);
        if (lease === null || lease.ttlMs <= SEND_DELAY_MS + 10) return lease;
        await new Promise((r) => setTimeout(r, SEND_DELAY_MS));
        return registry.lease(scopeId, objectId);
      },
    });
    // No sweeper yet: the lock expires in Redis but no expired event is published.
    await shortRegistry.acquire(ids.project, pageDocId, actor("alice"));
    const lease = await registry.lease(ids.project, pageDocId);
    expect(lease?.ttlMs).toBeGreaterThan(0);
    expect(lease?.ttlMs).toBeLessThanOrEqual(SHORT_TTL_SECONDS * 1000);
    const a = await open("alice", pageDocId);
    const b = await open("bob", pageDocId);
    await write("alice", a, "<h1>A</h1>");
    expect(serverText()).toContain("<h1>A</h1>");

    await waitFor(async () => (await registry.get(ids.project, pageDocId)) === null, "expiry");
    await write("alice", a, "<h2>expired</h2>");
    expect(serverText()).not.toContain("<h2>expired</h2>");
    expect(a.access).toEqual([{ type: "access", readOnly: true }]);

    // The late expired event changes nothing more.
    stopSweeper = startLockSweeper(shortRegistry, 50);
    await waitFor(async () => (await redis.zcard(LOCK_EXPIRY_INDEX)) === 0, "sweep", 5000);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.access).toEqual([{ type: "access", readOnly: true }]);
    expect(b.access).toEqual([]);

    await registry.acquire(ids.project, pageDocId, actor("bob"));
    await waitFor(() => b.access.length > 0, "Bob's grant");
    await write("bob", b, "<h3>B</h3>");
    expect(serverText()).toContain("<h3>B</h3>");
  });

  it("keeps a heartbeated lock writable past its original lifetime", async () => {
    await startServer();
    const grant = await shortRegistry.acquire(ids.project, pageDocId, actor("alice"));
    const a = await open("alice", pageDocId);
    for (let beat = 0; beat < 9; beat += 1) {
      await new Promise((r) => setTimeout(r, 100));
      await shortRegistry.heartbeat(ids.project, pageDocId, ids.alice, grant.token);
    }
    await write("alice", a, "<h1>still mine</h1>");
    expect(serverText()).toContain("<h1>still mine</h1>");
    expect(a.access).toEqual([]);
  });

  it("makes sources read-only while the lock events subscriber is down", async () => {
    await startServer();
    await registry.acquire(ids.project, pageDocId, actor("alice"));
    const a = await open("alice", pageDocId);
    await write("alice", a, "<h1>A</h1>");
    expect(serverText()).toContain("<h1>A</h1>");

    subscriber.disconnect();
    await waitFor(() => a.access.length > 0, "fail closed");
    expect(a.access).toEqual([{ type: "access", readOnly: true }]);
    await write("alice", a, "<h2>blind</h2>");
    expect(serverText()).not.toContain("<h2>blind</h2>");
    // The lock is still held: only the missing subscription blocks the write.
    expect(await registry.get(ids.project, pageDocId)).not.toBeNull();

    await subscriber.connect();
    await waitFor(() => a.access.length > 1, "resubscribed");
    expect(a.access).toEqual([
      { type: "access", readOnly: true },
      { type: "access", readOnly: false },
    ]);
    // Events flow again: a release still reaches the server.
    await registry.forceRelease(ids.project, pageDocId, "test");
    await waitFor(() => a.access.length > 2, "release after resubscribing");
    expect(a.access.at(-1)).toEqual({ type: "access", readOnly: true });
  });

  it("applies only the component lock holder's writes, apart from the page locks", async () => {
    await startServer();
    // Alice holds the page, Bob the component master: each lock covers its own subdocument.
    await registry.acquire(ids.project, pageDocId, actor("alice"));
    const grant = await registry.acquire(ids.project, componentDocId, actor("bob"));
    const a = await open("alice", componentDocId);
    const b = await open("bob", componentDocId);
    expect(a.provider.authorizedScope).toBe("readonly");
    expect(b.provider.authorizedScope).toBe("read-write");

    await writeTemplate("bob", b, "<i></i>");
    expect(serverTemplate()).toContain("<i></i>");
    await waitFor(
      () => componentSourceDoc(a.doc).get("template").includes("<i></i>"),
      "Alice sees Bob's change",
    );
    await writeTemplate("alice", a, "<b></b>");
    expect(serverTemplate()).not.toContain("<b></b>");
    expect(componentSourceDoc(b.doc).get("template")).not.toContain("<b></b>");

    // The lock moves to Alice: write access follows on the live connections.
    await registry.release(ids.project, componentDocId, ids.bob, grant.token);
    await registry.acquire(ids.project, componentDocId, actor("alice"));
    await waitFor(() => a.access.length > 0 && b.access.length > 0, "access messages");
    expect(a.access).toEqual([{ type: "access", readOnly: false }]);
    expect(b.access).toEqual([{ type: "access", readOnly: true }]);
    await writeTemplate("bob", b, "<s></s>");
    expect(serverTemplate()).not.toContain("<s></s>");
    expect(connects.get(ids.alice)).toBe(1);
    expect(connects.get(ids.bob)).toBe(1);
  });

  it("refuses component writes once the lease is over, before the expiry event", async () => {
    await startServer();
    // No sweeper: the lock expires in Redis but no expired event is published, so only the write
    // gate's lease deadline stops the former holder.
    await shortRegistry.acquire(ids.project, componentDocId, actor("alice"));
    const a = await open("alice", componentDocId);
    await writeTemplate("alice", a, "<em></em>");
    expect(serverTemplate()).toContain("<em></em>");

    await waitFor(async () => (await registry.get(ids.project, componentDocId)) === null, "expiry");
    await writeTemplate("alice", a, "<u></u>");
    expect(serverTemplate()).not.toContain("<u></u>");
    expect(a.access).toEqual([{ type: "access", readOnly: true }]);
  });

  it("leaves the project document writable for every editor", async () => {
    await startServer();
    await registry.acquire(ids.project, pageDocId, actor("alice"));
    const a = await open("alice", projectDocId);
    const b = await open("bob", projectDocId);
    expect(b.provider.authorizedScope).toBe("read-write");
    b.doc.getMap("scratch").set("by", "bob");
    await waitFor(() => a.doc.getMap("scratch").get("by") === "bob", "Bob's project edit");
    expect(locks.trackedCount()).toBe(0);
    expect(b.access).toEqual([]);
  });
});
