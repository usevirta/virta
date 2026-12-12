import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { documentName } from "@virta/schema";
import {
  createDb,
  docs,
  libraries,
  projectMembersOverride,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { createSession } from "@virta/schema/session";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { loadConfig, type Config } from "./config";
import { createCollabServer, type CollabServer } from "./server";
import { startTestAccess } from "./testing/test-access";
import { startTestLocks } from "./testing/test-locks";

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
  url.pathname = "/12";
  return url.toString();
})();

const WEB_URL = "http://localhost:5180";
const SERVICE_TOKEN = "service-token-for-collab-integration-tests";

type Outcome = { scope: string } | { denied: string };

async function waitFor(check: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("collab server authentication", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const providers: HocuspocusProvider[] = [];
  let db: Db;
  let config: Config;
  let server: CollabServer;
  let testLocks: Awaited<ReturnType<typeof startTestLocks>>;
  let testAccess: Awaited<ReturnType<typeof startTestAccess>>;
  let url: string;

  const ids = {
    editor: randomUUID(),
    viewer: randomUUID(),
    restricted: randomUUID(),
    outsider: randomUUID(),
    workspace: randomUUID(),
    otherWorkspace: randomUUID(),
    project: randomUUID(),
    projectDoc: randomUUID(),
    pageDoc: randomUUID(),
    library: randomUUID(),
    libraryDoc: randomUUID(),
    librarySource: randomUUID(),
  };
  const cookies: Record<"editor" | "viewer" | "restricted" | "outsider", string> = {
    editor: "",
    viewer: "",
    restricted: "",
    outsider: "",
  };

  /** Opens a provider in Node with the given Cookie / Origin headers and waits for the verdict. */
  async function connect(
    docId: string,
    options: { cookie?: string; token?: string; origin?: string } = {},
  ): Promise<{ provider: HocuspocusProvider; doc: Y.Doc; outcome: Outcome }> {
    const headers: Record<string, string> = {};
    if (options.cookie) headers["cookie"] = options.cookie;
    if (options.origin) headers["origin"] = options.origin;
    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers });
      }
    }
    const doc = new Y.Doc();
    const outcome = new Promise<Outcome>((resolveOutcome) => {
      const provider = new HocuspocusProvider({
        websocketProvider: new HocuspocusProviderWebsocket({
          url,
          WebSocketPolyfill: HeaderWebSocket,
        }),
        name: documentName(docId),
        document: doc,
        token: options.token ?? null,
        onAuthenticated: ({ scope }) => resolveOutcome({ scope }),
        onAuthenticationFailed: ({ reason }) => resolveOutcome({ denied: reason }),
      });
      providers.push(provider);
      provider.attach();
    });
    const result = await outcome;
    const provider = providers.at(-1) as HocuspocusProvider;
    if ("scope" in result) await waitFor(() => provider.isSynced, "initial sync");
    return { provider, doc, outcome: result };
  }

  const serverDoc = (docId: string) => server.hocuspocus.documents.get(documentName(docId));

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
      { id: ids.restricted, email: `restricted-${ids.restricted}@example.com`, name: "Restricted" },
      { id: ids.outsider, email: `outsider-${ids.outsider}@example.com`, name: "Outsider" },
    ]);
    await db.insert(workspaces).values([
      { id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` },
      { id: ids.otherWorkspace, name: "Other", slug: `other-${ids.otherWorkspace}` },
    ]);
    await db.insert(workspaceMembers).values([
      { workspaceId: ids.workspace, userId: ids.editor, role: "editor" },
      { workspaceId: ids.workspace, userId: ids.viewer, role: "viewer" },
      { workspaceId: ids.workspace, userId: ids.restricted, role: "editor" },
      { workspaceId: ids.otherWorkspace, userId: ids.outsider, role: "admin" },
    ]);
    await db.insert(projects).values({
      id: ids.project,
      workspaceId: ids.workspace,
      name: "Site",
      slug: "site",
      createdBy: ids.editor,
    });
    await db
      .insert(projectMembersOverride)
      .values({ projectId: ids.project, userId: ids.restricted, role: "viewer" });
    await db.insert(docs).values({ id: ids.projectDoc, kind: "project", ownerId: ids.project });
    await db.insert(docs).values({
      id: ids.pageDoc,
      kind: "page",
      ownerId: ids.project,
      parentDocId: ids.projectDoc,
    });

    await db.insert(docs).values({ id: ids.libraryDoc, kind: "library", ownerId: ids.library });
    await db.insert(libraries).values({
      id: ids.library,
      scope: "workspace",
      workspaceId: ids.workspace,
      name: "Acme UI",
      prefix: "acme",
      docId: ids.libraryDoc,
    });
    await db.insert(docs).values({
      id: ids.librarySource,
      kind: "component",
      ownerId: ids.library,
      parentDocId: ids.libraryDoc,
    });

    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      WEB_URL,
      SESSION_COOKIE_SECURE: "false",
      COLLAB_SERVICE_TOKEN: SERVICE_TOKEN,
    });
    const lifetime = {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    };
    for (const who of ["editor", "viewer", "restricted", "outsider"] as const) {
      cookies[who] = `virta_session=${await createSession(redis, ids[who], lifetime)}`;
    }

    testLocks = await startTestLocks(redis);
    testAccess = await startTestAccess(redis, { config, db, locks: testLocks.locks });
    server = createCollabServer({
      config,
      db,
      redis,
      locks: testLocks.locks,
      access: testAccess.access,
    });
    const { port } = await server.listen(0, "127.0.0.1");
    url = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    for (const provider of providers) {
      provider.destroy();
      provider.configuration.websocketProvider.destroy();
    }
    await server.close();
    await testAccess.stop();
    await testLocks.stop();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("lets an editor write and keeps a viewer read-only", async () => {
    const editor = await connect(ids.projectDoc, { cookie: cookies.editor, origin: WEB_URL });
    const viewer = await connect(ids.projectDoc, { cookie: cookies.viewer, origin: WEB_URL });
    expect(editor.outcome).toEqual({ scope: "read-write" });
    expect(viewer.outcome).toEqual({ scope: "readonly" });

    editor.doc.getMap("probe").set("editor", "written");
    await waitFor(
      () => serverDoc(ids.projectDoc)?.getMap("probe").get("editor") === "written",
      "server",
    );
    await waitFor(() => viewer.doc.getMap("probe").get("editor") === "written", "viewer");

    // Messages on one connection are processed in order: once the awareness update that follows
    // the viewer's write has reached the server, the write has been handled (and refused).
    viewer.doc.getMap("probe").set("viewer", "ignored");
    viewer.provider.setAwarenessField("marker", "after-write");
    await waitFor(
      () =>
        [...(serverDoc(ids.projectDoc)?.awareness.getStates().values() ?? [])].some(
          (state) => (state as { marker?: string }).marker === "after-write",
        ),
      "viewer awareness",
    );
    expect(serverDoc(ids.projectDoc)?.getMap("probe").get("viewer")).toBeUndefined();
    expect(editor.doc.getMap("probe").get("viewer")).toBeUndefined();
  });

  it("lets workspace editors edit a library draft and keeps viewers and outsiders out", async () => {
    const editor = await connect(ids.libraryDoc, { cookie: cookies.editor, origin: WEB_URL });
    const viewer = await connect(ids.libraryDoc, { cookie: cookies.viewer, origin: WEB_URL });
    expect(editor.outcome).toEqual({ scope: "read-write" });
    expect(viewer.outcome).toEqual({ scope: "readonly" });
    expect((await connect(ids.libraryDoc, { cookie: cookies.outsider })).outcome).toEqual({
      denied: "forbidden",
    });

    editor.doc.getMap("library").set("prefix", "acme");
    await waitFor(
      () => serverDoc(ids.libraryDoc)?.getMap("library").get("prefix") === "acme",
      "server",
    );
    viewer.doc.getMap("library").set("viewer", "ignored");
    viewer.provider.setAwarenessField("marker", "after-library-write");
    await waitFor(
      () =>
        [...(serverDoc(ids.libraryDoc)?.awareness.getStates().values() ?? [])].some(
          (state) => (state as { marker?: string }).marker === "after-library-write",
        ),
      "viewer awareness",
    );
    expect(serverDoc(ids.libraryDoc)?.getMap("library").get("viewer")).toBeUndefined();
  });

  it("authorizes component sources of a library against the library, locked per library", async () => {
    // Without the lock nobody writes a source, not even an editor.
    expect((await connect(ids.librarySource, { cookie: cookies.editor })).outcome).toEqual({
      scope: "readonly",
    });
    await testLocks.registry.acquire(ids.library, ids.librarySource, {
      actorId: ids.editor,
      actorKind: "user",
      actorName: "Editor",
    });
    expect((await connect(ids.librarySource, { cookie: cookies.editor })).outcome).toEqual({
      scope: "read-write",
    });
    expect((await connect(ids.librarySource, { cookie: cookies.viewer })).outcome).toEqual({
      scope: "readonly",
    });
    expect((await connect(ids.librarySource, { cookie: cookies.outsider })).outcome).toEqual({
      denied: "forbidden",
    });
  });

  it("applies project overrides that restrict a member to read-only", async () => {
    const restricted = await connect(ids.projectDoc, { cookie: cookies.restricted });
    expect(restricted.outcome).toEqual({ scope: "readonly" });
  });

  it("authorizes page subdocuments against the parent project", async () => {
    await testLocks.registry.acquire(ids.project, ids.pageDoc, {
      actorId: ids.editor,
      actorKind: "user",
      actorName: "Editor",
    });
    expect((await connect(ids.pageDoc, { cookie: cookies.editor })).outcome).toEqual({
      scope: "read-write",
    });
    expect((await connect(ids.pageDoc, { cookie: cookies.viewer })).outcome).toEqual({
      scope: "readonly",
    });
    expect((await connect(ids.pageDoc, { cookie: cookies.outsider })).outcome).toEqual({
      denied: "forbidden",
    });
  });

  it("rejects an unauthenticated connection", async () => {
    expect((await connect(ids.projectDoc)).outcome).toEqual({ denied: "unauthenticated" });
    expect((await connect(ids.projectDoc, { cookie: "virta_session=forged" })).outcome).toEqual({
      denied: "unauthenticated",
    });
  });

  it("rejects a user from another workspace", async () => {
    expect((await connect(ids.projectDoc, { cookie: cookies.outsider })).outcome).toEqual({
      denied: "forbidden",
    });
  });

  it("rejects unknown documents", async () => {
    expect((await connect(randomUUID(), { cookie: cookies.editor })).outcome).toEqual({
      denied: "forbidden",
    });
  });

  it("accepts the service token and rejects a wrong one", async () => {
    expect((await connect(ids.projectDoc, { token: SERVICE_TOKEN })).outcome).toEqual({
      scope: "read-write",
    });
    expect((await connect(ids.projectDoc, { token: "x".repeat(42) })).outcome).toEqual({
      denied: "unauthenticated",
    });
  });

  it("refuses WebSocket upgrades from a foreign origin", async () => {
    const status = await new Promise<number | undefined>((resolveStatus, reject) => {
      const ws = new WebSocket(url, {
        headers: { origin: "http://evil.example", cookie: cookies.editor },
      });
      ws.on("unexpected-response", (_req, res) => {
        resolveStatus(res.statusCode);
        ws.terminate();
      });
      ws.on("error", (error) => reject(error));
      ws.on("open", () => reject(new Error("upgrade accepted")));
    });
    expect(status).toBe(403);
  });
});
