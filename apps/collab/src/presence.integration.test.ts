import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { documentName, type BoardId, type NodeId } from "@virta/schema";
import {
  createDb,
  docs,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import {
  createPresencePublisher,
  PRESENCE_FIELD,
  presenceColor,
  readPeers,
  type PresenceActor,
} from "@virta/schema/presence";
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
const BOARD = "board0000001" as BoardId;
const NODE = "node00000001" as NodeId;

async function waitFor(check: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("presence over the collab server", () => {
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
    workspace: randomUUID(),
    project: randomUUID(),
    projectDoc: randomUUID(),
  };
  const cookies = { editor: "", viewer: "" };

  /** Opens the project document as a browser would (session cookie, web origin) and syncs it. */
  async function connect(cookie: string): Promise<HocuspocusProvider> {
    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { cookie, origin: WEB_URL } });
      }
    }
    const provider = new HocuspocusProvider({
      websocketProvider: new HocuspocusProviderWebsocket({
        url,
        WebSocketPolyfill: HeaderWebSocket,
      }),
      name: documentName(ids.projectDoc),
      document: new Y.Doc(),
    });
    providers.push(provider);
    provider.attach();
    await waitFor(() => provider.isSynced, "initial sync");
    return provider;
  }

  const actor = (id: string, name: string): PresenceActor => ({
    id,
    kind: "user",
    name,
    avatar: null,
    color: presenceColor("user", id),
  });

  const peersOf = (provider: HocuspocusProvider) => {
    const awareness = provider.awareness;
    return awareness ? readPeers(awareness.getStates(), awareness.clientID) : [];
  };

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
    await db.insert(projects).values({
      id: ids.project,
      workspaceId: ids.workspace,
      name: "Site",
      slug: "site",
      createdBy: ids.editor,
    });
    await db.insert(docs).values({ id: ids.projectDoc, kind: "project", ownerId: ids.project });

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
    for (const who of ["editor", "viewer"] as const) {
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

  it("lets two clients see each other's presence, a read-only viewer included", async () => {
    const editor = await connect(cookies.editor);
    const viewer = await connect(cookies.viewer);
    if (!editor.awareness || !viewer.awareness) throw new Error("Providers without awareness");

    const editorPresence = createPresencePublisher(editor.awareness, actor(ids.editor, "Editor"));
    const viewerPresence = createPresencePublisher(viewer.awareness, actor(ids.viewer, "Viewer"));
    editorPresence.update({
      boardId: BOARD,
      cursor: { x: 120, y: 80 },
      selection: { nodeIds: [NODE], vid: null },
      viewport: { x: 0, y: 0, w: 1280, h: 720 },
    });
    viewerPresence.update({ boardId: BOARD, cursor: { x: -40, y: 300 } });

    await waitFor(
      () => peersOf(viewer).some((peer) => peer.cursor?.x === 120),
      "the editor's presence at the viewer",
    );
    await waitFor(
      () => peersOf(editor).some((peer) => peer.cursor?.x === -40),
      "the viewer's presence at the editor",
    );
    expect(peersOf(viewer)).toEqual([
      expect.objectContaining({
        clientId: editor.awareness.clientID,
        actor: actor(ids.editor, "Editor"),
        boardId: BOARD,
        selection: { nodeIds: [NODE], vid: null },
        viewport: { x: 0, y: 0, w: 1280, h: 720 },
      }),
    ]);
    expect(peersOf(editor)).toEqual([
      expect.objectContaining({
        clientId: viewer.awareness.clientID,
        actor: actor(ids.viewer, "Viewer"),
      }),
    ]);

    // A malformed state from a peer reaches the other client but is ignored there.
    editor.setAwarenessField(PRESENCE_FIELD, { actor: { name: "Mallory" }, cursor: "here" });
    await waitFor(() => peersOf(viewer).length === 0, "the malformed presence ignored");

    // Leaving clears the presence for the others.
    viewerPresence.destroy();
    await waitFor(() => peersOf(editor).length === 0, "the viewer's presence removed");
  });
});
