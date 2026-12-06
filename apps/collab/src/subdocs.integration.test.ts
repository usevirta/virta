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
  createPageSourceDoc,
  createProjectDoc,
  CURRENT_SCHEMA_VERSION,
  documentName,
  pageSourceDoc,
  pageSourceToJSON,
} from "@virta/schema";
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
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { loadConfig, type Config } from "./config";
import { createPersistence, type LogEntry } from "./persistence";
import { createCollabServer, type CollabServer } from "./server";
import { startTestAccess } from "./testing/test-access";
import { startTestLocks } from "./testing/test-locks";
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
  url.pathname = "/11";
  return url.toString();
})();

const LONG_INTERVAL_MS = 60_000;

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("page subdocuments", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const logs: LogEntry[] = [];
  const contexts: ConnectionContext[] = [];
  let db: Db;
  let config: Config;
  let cookie = "";
  let viewerCookie = "";
  let foreignPageDocId = "";
  let servers: CollabServer[] = [];
  let lockHandles: { stop(): Promise<void> }[] = [];
  let sockets: HocuspocusProviderWebsocket[] = [];
  let projectDocId = "";
  let pageDocId = "";

  const ids = {
    editor: randomUUID(),
    viewer: randomUUID(),
    workspace: randomUUID(),
    project: randomUUID(),
    otherWorkspace: randomUUID(),
    otherProject: randomUUID(),
  };

  async function startServer(): Promise<{ server: CollabServer; url: string }> {
    const persistence = createPersistence({
      db,
      flushIntervalMs: LONG_INTERVAL_MS,
      flushMaxUpdates: 100,
      retry: { initialDelayMs: 50, maxDelayMs: 200 },
      log: (entry) => logs.push(entry),
    });
    // The editor holds the page lock, so the page is writable for them and only for them.
    const testLocks = await startTestLocks(redis);
    lockHandles.push(testLocks);
    const testAccess = await startTestAccess(redis, { config, db, locks: testLocks.locks });
    lockHandles.push(testAccess);
    await testLocks.registry.acquire(ids.project, pageDocId, {
      actorId: ids.editor,
      actorKind: "user",
      actorName: "Editor",
    });
    const server = createCollabServer({
      config,
      db,
      redis,
      locks: testLocks.locks,
      access: testAccess.access,
      extensions: [
        persistence,
        {
          connected: ({ context }) => {
            contexts.push(context);
            return Promise.resolve();
          },
        },
      ],
    });
    servers.push(server);
    const { port } = await server.listen(0, "127.0.0.1");
    return { server, url: `ws://127.0.0.1:${port}` };
  }

  /** One socket per client, as the web app opens it; every document is multiplexed over it. */
  function openSocket(url: string, sessionCookie = cookie): HocuspocusProviderWebsocket {
    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { cookie: sessionCookie } });
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: HeaderWebSocket });
    sockets.push(socket);
    return socket;
  }

  async function open(socket: HocuspocusProviderWebsocket, docId: string) {
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: documentName(docId),
      document: doc,
    });
    provider.attach();
    await waitFor(() => provider.isSynced, `sync of ${docId}`);
    return { doc, provider };
  }

  /** Opens a document and reports how the server judged it: synced, or denied with its reason. */
  async function tryOpen(socket: HocuspocusProviderWebsocket, docId: string) {
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: documentName(docId),
      document: doc,
    });
    let denial: string | null = null;
    provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
      denial = reason;
    });
    provider.attach();
    await waitFor(() => provider.isSynced || denial !== null, `outcome of ${docId}`);
    return { doc, provider, denial: denial as string | null };
  }

  const serverDoc = (server: CollabServer, docId: string) =>
    server.hocuspocus.documents.get(documentName(docId));

  const rowsOf = (docId: string) =>
    db.select({ id: docUpdates.id }).from(docUpdates).where(eq(docUpdates.docId, docId));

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
      .values({ id: ids.editor, email: `editor-${ids.editor}@example.com`, name: "Editor" });
    await db
      .insert(workspaces)
      .values({ id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: ids.workspace, userId: ids.editor, role: "editor" });
    await db
      .insert(users)
      .values({ id: ids.viewer, email: `viewer-${ids.viewer}@example.com`, name: "Viewer" });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: ids.workspace, userId: ids.viewer, role: "viewer" });
    await db.insert(projects).values({
      id: ids.project,
      workspaceId: ids.workspace,
      name: "Site",
      slug: "site",
      createdBy: ids.editor,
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

    // The page subdocument exactly as the pages API creates it: a row under the project document
    // and an initial checkpoint, no updates.
    const [pageRow] = await db
      .insert(docs)
      .values({ kind: "page", ownerId: ids.project, parentDocId: projectDocId })
      .returning({ id: docs.id });
    if (!pageRow) throw new Error("page doc insert returned no row");
    pageDocId = pageRow.id;
    const initial = createPageSourceDoc({ html: '<main data-vid="aaaaaaaa"></main>' }, "system");
    await db.insert(docCheckpoints).values({
      docId: pageDocId,
      state: Y.encodeStateAsUpdate(initial),
      uptoUpdateId: 0n,
    });

    // A page of a project in a workspace the users above do not belong to.
    await db.insert(workspaces).values({
      id: ids.otherWorkspace,
      name: "Other",
      slug: `other-${ids.otherWorkspace}`,
    });
    await db.insert(projects).values({
      id: ids.otherProject,
      workspaceId: ids.otherWorkspace,
      name: "Elsewhere",
      slug: "elsewhere",
      createdBy: ids.editor,
    });
    const [otherProjectRow] = await db
      .insert(docs)
      .values({ kind: "project", ownerId: ids.otherProject, schemaVersion: CURRENT_SCHEMA_VERSION })
      .returning({ id: docs.id });
    if (!otherProjectRow) throw new Error("other project doc insert returned no row");
    const [foreignRow] = await db
      .insert(docs)
      .values({ kind: "page", ownerId: ids.otherProject, parentDocId: otherProjectRow.id })
      .returning({ id: docs.id });
    if (!foreignRow) throw new Error("foreign page doc insert returned no row");
    foreignPageDocId = foreignRow.id;
    await db.insert(docCheckpoints).values({
      docId: foreignPageDocId,
      state: Y.encodeStateAsUpdate(createPageSourceDoc({ html: "<main></main>" }, "system")),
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
    cookie = `virta_session=${await createSession(redis, ids.editor, {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    })}`;
    viewerCookie = `virta_session=${await createSession(redis, ids.viewer, {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    })}`;
  });

  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    sockets = [];
    for (const server of servers) await server.close();
    servers = [];
    for (const handle of lockHandles) await handle.stop();
    lockHandles = [];
    contexts.length = 0;
    expect(logs).toEqual([]);
  });

  afterAll(async () => {
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("loads the initial checkpoint without migrating or writing anything", async () => {
    const versionOf = async () =>
      (
        await db
          .select({ schemaVersion: docs.schemaVersion })
          .from(docs)
          .where(eq(docs.id, pageDocId))
      )[0]?.schemaVersion;
    const versionBefore = await versionOf();
    const { server, url } = await startServer();
    const socket = openSocket(url);
    const page = await open(socket, pageDocId);

    expect(pageSourceToJSON(page.doc)).toEqual({
      html: '<main data-vid="aaaaaaaa"></main>',
      css: "",
      js: "",
      managedCss: "",
    });
    expect(contexts).toMatchObject([{ docId: pageDocId, docKind: "page" }]);

    page.provider.destroy();
    await waitFor(() => server.hocuspocus.documents.size === 0, "page unload");
    expect(await rowsOf(pageDocId)).toEqual([]);
    expect(await versionOf()).toBe(versionBefore);
  });

  it("persists edits to a page subdocument and reloads them after a restart", async () => {
    const first = await startServer();
    const socket = openSocket(first.url);
    const project = await open(socket, projectDocId);
    const page = await open(socket, pageDocId);
    // Both documents share one WebSocket.
    expect(project.provider.configuration.websocketProvider).toBe(
      page.provider.configuration.websocketProvider,
    );

    const source = pageSourceDoc(page.doc);
    source.text("html").insert(source.get("html").indexOf("</main>"), "<h1>Hello</h1>");
    source.replace("css", "h1 { color: red; }", "user");
    const serverPage = () => first.server.hocuspocus.documents.get(documentName(pageDocId));
    await waitFor(
      () => serverPage()?.getText("css").toJSON() === "h1 { color: red; }",
      "server to apply the page edits",
    );
    const expected = pageSourceToJSON(page.doc);
    const projectBefore = Y.encodeStateVector(project.doc);

    // Shutdown with the client connected flushes the page buffer like a project one.
    await first.server.close();
    servers = [];
    socket.destroy();
    sockets = [];
    expect((await rowsOf(pageDocId)).length).toBeGreaterThan(0);
    expect(await rowsOf(projectDocId)).toEqual([]);

    const second = await startServer();
    const reopened = openSocket(second.url);
    const reloaded = await open(reopened, pageDocId);
    expect(pageSourceToJSON(reloaded.doc)).toEqual(expected);
    expect(expected.html).toBe('<main data-vid="aaaaaaaa"><h1>Hello</h1></main>');

    // The project document is untouched by page edits.
    const projectAgain = await open(reopened, projectDocId);
    expect(Y.encodeStateVector(projectAgain.doc)).toEqual(projectBefore);
  });
  it("refuses a foreign page on a shared socket without disturbing the other documents", async () => {
    const { server, url } = await startServer();
    const socket = openSocket(url);
    const project = await open(socket, projectDocId);

    const foreign = await tryOpen(socket, foreignPageDocId);
    expect(foreign.denial).toBe("forbidden");
    expect(foreign.provider.isSynced).toBe(false);
    expect(serverDoc(server, foreignPageDocId)).toBeUndefined();
    expect(project.provider.isSynced).toBe(true);
    expect(socket.status).toBe(WebSocketStatus.Connected);

    // The project document keeps syncing and a permitted page opens on the same socket.
    const projectMap = project.doc.getMap("scratch");
    projectMap.set("probe", 1);
    await waitFor(
      () => serverDoc(server, projectDocId)?.getMap("scratch").get("probe") === 1,
      "project edit after the refusal",
    );
    const page = await open(socket, pageDocId);
    expect(pageSourceToJSON(page.doc).html).toContain("<main");
    expect(socket.status).toBe(WebSocketStatus.Connected);
  });

  it("gives viewers read-only documents and editors read-write ones", async () => {
    const { server, url } = await startServer();
    const viewerSocket = openSocket(url, viewerCookie);
    const viewerProject = await open(viewerSocket, projectDocId);
    const viewerPage = await open(viewerSocket, pageDocId);
    expect(viewerProject.provider.authorizedScope).toBe("readonly");
    expect(viewerPage.provider.authorizedScope).toBe("readonly");

    const marker = "<!-- viewer edit -->";
    pageSourceDoc(viewerPage.doc).text("html").insert(0, marker);
    viewerProject.doc.getMap("scratch").set("viewer", true);

    const editorSocket = openSocket(url);
    const editorProject = await open(editorSocket, projectDocId);
    const editorPage = await open(editorSocket, pageDocId);
    expect(editorProject.provider.authorizedScope).toBe("read-write");
    expect(editorPage.provider.authorizedScope).toBe("read-write");

    // The editor's own edit round-trips, so the server has handled everything sent before it.
    pageSourceDoc(editorPage.doc).text("css").insert(0, "/* editor */");
    await waitFor(
      () => serverDoc(server, pageDocId)?.getText("css").toJSON().includes("/* editor */") ?? false,
      "editor edit on the server",
    );
    expect(serverDoc(server, pageDocId)?.getText("html").toJSON()).not.toContain(marker);
    expect(serverDoc(server, projectDocId)?.getMap("scratch").get("viewer")).toBeUndefined();
    expect(pageSourceToJSON(editorPage.doc).html).not.toContain(marker);
  });

  it("resyncs the project and its subdocuments after the socket drops", async () => {
    const { server, url } = await startServer();
    const socket = openSocket(url);
    const project = await open(socket, projectDocId);
    const page = await open(socket, pageDocId);

    const dropped = socket.webSocket as WebSocket | null;
    if (!dropped) throw new Error("socket has no underlying WebSocket");
    dropped.terminate();
    await waitFor(() => !project.provider.isSynced && !page.provider.isSynced, "disconnect");
    await waitFor(() => project.provider.isSynced && page.provider.isSynced, "resync", 20_000);
    expect(socket.status).toBe(WebSocketStatus.Connected);

    const marker = `/* after reconnect ${randomUUID()} */`;
    pageSourceDoc(page.doc).text("js").insert(0, marker);
    project.doc.getMap("scratch").set("after", true);
    await waitFor(
      () =>
        (serverDoc(server, pageDocId)?.getText("js").toJSON().includes(marker) ?? false) &&
        serverDoc(server, projectDocId)?.getMap("scratch").get("after") === true,
      "edits after reconnect reach the server",
    );
  });
});
