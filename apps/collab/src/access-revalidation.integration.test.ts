import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { IncomingMessage, type Extension } from "@hocuspocus/server";
import { CollabAccessMessage, documentName } from "@virta/schema";
import { agentCollabToken, generateAgentSessionSecret } from "@virta/schema/agent-sessions";
import {
  apiTokens,
  oauthGrants,
  oauthTokens,
  agentSessions,
  createDb,
  docs,
  projectMembersOverride,
  shareLinks,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { createSession, hashToken, revokeSession } from "@virta/schema/session";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { authDepsFrom, createAccessCheck, type AccessCheck, type ConnectionContext } from "./auth";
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
  url.pathname = "/9";
  return url.toString();
})();

/** Long enough that only events (not the periodic re-check) can explain a change. */
const NO_PERIODIC_MS = 600_000;
const SHORT_PERIODIC_MS = 100;

async function waitFor(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A promise opened by hand: code awaiting `wait` resumes on `open`. */
function barrier() {
  let open: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** Hocuspocus message types the client must never see after losing access. */
const SYNC = 0;
const AWARENESS = 1;
const SYNC_REPLY = 4;
const CLOSE = 7;
const STATE_TYPES = [SYNC, AWARENESS, SYNC_REPLY];

const USERS = ["editor", "member", "holder"] as const;
type User = (typeof USERS)[number];

type Client = {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  /** Reasons of every permission-denied message, the initial verdict included. */
  denied: string[];
  /** Messages received on the socket when the first denial arrived. */
  deniedAt: number;
  /** Transport the first denial arrived on. */
  deniedOn: number;
  access: CollabAccessMessage[];
  authenticated: number;
};

/**
 * One message received on a socket: its document, Hocuspocus message type, and the transport
 * (0 for the original WebSocket, then one more per automatic reconnection).
 */
type Received = { name: string; type: number; transport: number };

type Socket = {
  socket: HocuspocusProviderWebsocket;
  closes: () => number;
  received: Received[];
};

type ServerOptions = {
  intervalMs?: number;
  deadlineMs?: number;
  maxFailures?: number;
  maxConcurrentChecks?: number;
  check?: AccessCheck;
  config?: Partial<Config>;
};

describe("access re-validation on open connections", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const ids = {
    editor: randomUUID(),
    member: randomUUID(),
    holder: randomUUID(),
    workspace: randomUUID(),
    project: randomUUID(),
    projectDoc: randomUUID(),
    pageDoc: randomUUID(),
    lateDoc: randomUUID(),
    lateRoot: randomUUID(),
    lateProject: randomUUID(),
    otherWorkspace: randomUUID(),
    otherProject: randomUUID(),
  };
  const cookies: Record<User, string> = { editor: "", member: "", holder: "" };
  const sessions: Record<User, string> = { editor: "", member: "", holder: "" };
  const handled = new Map<string, number>();
  /** Test hooks into the server: a slow document load, a stalled message. */
  const hooks: {
    loading?: { docId: string; reached: boolean; gate: ReturnType<typeof barrier> };
    stalling?: { who: string; reached: number; gate: ReturnType<typeof barrier> };
  } = {};
  let db: Db;
  let config: Config;
  let server: CollabServer;
  let url = "";
  let testLocks: Awaited<ReturnType<typeof startTestLocks>>;
  let testAccess: Awaited<ReturnType<typeof startTestAccess>>;
  let sockets: HocuspocusProviderWebsocket[] = [];

  const serverDoc = (docId: string) => server.hocuspocus.documents.get(documentName(docId));
  const userOf = (context: ConnectionContext) =>
    context.actor.kind === "user" ? context.actor.userId : "service";
  const connectedUsers = (docId: string) =>
    (serverDoc(docId)?.getConnections() ?? []).map((connection) =>
      userOf(connection.context as ConnectionContext),
    );
  const handledBy = (who: User, docId: string) =>
    handled.get(`${ids[who]}:${documentName(docId)}`) ?? 0;

  const testExtension: Extension<ConnectionContext> = {
    onLoadDocument: async ({ documentName: name, document }) => {
      const loading = hooks.loading;
      if (!loading || name !== documentName(loading.docId)) return;
      loading.reached = true;
      await loading.gate.wait;
      document.getMap("probe").set("loaded", "secret");
    },
    beforeHandleMessage: async ({ context }) => {
      const stalling = hooks.stalling;
      if (!stalling || userOf(context) !== stalling.who) return;
      stalling.reached += 1;
      await stalling.gate.wait;
    },
    afterHandleMessage: ({ context, documentName: name }) => {
      const key = `${userOf(context)}:${name}`;
      handled.set(key, (handled.get(key) ?? 0) + 1);
      return Promise.resolve();
    },
  };

  async function startServer(options: ServerOptions = {}) {
    const serverConfig = { ...config, ...options.config };
    testLocks = await startTestLocks(redis);
    testAccess = await startTestAccess(
      redis,
      { config: serverConfig, db, locks: testLocks.locks },
      { ...options, intervalMs: options.intervalMs ?? NO_PERIODIC_MS },
    );
    server = createCollabServer({
      config: serverConfig,
      db,
      redis,
      locks: testLocks.locks,
      access: testAccess.access,
      extensions: [testExtension],
    });
    const { port } = await server.listen(0, "127.0.0.1");
    url = `ws://127.0.0.1:${port}`;
  }

  function openSocket(who: User, cookie = cookies[who]): Socket {
    const received: Received[] = [];
    let transports = 0;
    class HeaderWebSocket extends WebSocket {
      constructor(address: string) {
        super(address, { headers: { cookie } });
        const transport = transports++;
        // Registered before the provider's handler: a message is recorded before it is handled.
        this.on("message", (data: Buffer) => {
          const message = new IncomingMessage(new Uint8Array(data));
          const address = message.readVarString();
          const name = address.split("\0")[0] ?? address;
          received.push({ name, type: message.readVarUint(), transport });
        });
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: HeaderWebSocket });
    sockets.push(socket);
    let closes = 0;
    socket.on("close", () => {
      closes += 1;
    });
    return { socket, closes: () => closes, received };
  }

  /** Attaches a provider without waiting for the outcome. */
  function attach(
    socket: Socket,
    docId: string,
    sessionAwareness = false,
    token: string | null = null,
  ): Client {
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({
      websocketProvider: socket.socket,
      name: documentName(docId),
      document: doc,
      token,
      sessionAwareness,
    });
    const client: Client = {
      doc,
      provider,
      denied: [],
      deniedAt: -1,
      deniedOn: -1,
      access: [],
      authenticated: 0,
    };
    provider.on("authenticated", () => {
      client.authenticated += 1;
    });
    provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
      if (client.denied.length === 0) {
        client.deniedAt = socket.received.length;
        client.deniedOn = socket.received.at(-1)?.transport ?? -1;
      }
      client.denied.push(reason);
    });
    provider.on("stateless", ({ payload }: { payload: string }) => {
      client.access.push(CollabAccessMessage.parse(JSON.parse(payload)));
    });
    provider.attach();
    return client;
  }

  async function open(socket: Socket, docId: string, sessionAwareness = false): Promise<Client> {
    const client = attach(socket, docId, sessionAwareness);
    await waitFor(() => client.provider.isSynced, `sync of ${docId}`);
    return client;
  }

  /** Types of the messages a document received on a socket from index `from` on. */
  const typesFor = (socket: Socket, docId: string, from = 0) =>
    socket.received
      .slice(from)
      .filter(({ name }) => name === documentName(docId))
      .map(({ type }) => type);

  /** Clients whose awareness state carries `field`, as `observer` sees them. */
  const awareOf = (observer: Client, field: string) =>
    [...(observer.provider.awareness?.getStates().values() ?? [])].filter(
      (state) => field in state,
    );

  /** Waits until the access re-validation has received every event published so far. */
  async function publishAndWait(event: Parameters<typeof testAccess.publish>[0]): Promise<void> {
    const before = testAccess.access.opening().since;
    await testAccess.publish(event);
    await waitFor(() => testAccess.access.opening().since > before, "the event reaches collab");
  }

  /** Writes a probe value and waits until the server has handled that message. */
  async function write(who: User, client: Client, docId: string, key: string): Promise<void> {
    await pause(50);
    const before = handledBy(who, docId);
    client.doc.getMap("probe").set(key, who);
    await waitFor(() => handledBy(who, docId) > before, `${who}'s write handled`);
  }

  const probe = (docId: string, key: string) => serverDoc(docId)?.getMap("probe").get(key);

  async function setRole(who: User, role: "editor" | "viewer" | null): Promise<void> {
    const where = and(
      eq(workspaceMembers.workspaceId, ids.workspace),
      eq(workspaceMembers.userId, ids[who]),
    );
    if (role === null) {
      await db.delete(workspaceMembers).where(where);
      return;
    }
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: ids.workspace, userId: ids[who], role })
      .onConflictDoUpdate({
        target: [workspaceMembers.workspaceId, workspaceMembers.userId],
        set: { role },
      });
  }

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
      .values(
        USERS.map((who) => ({ id: ids[who], email: `${who}-${ids[who]}@example.com`, name: who })),
      );
    await db
      .insert(workspaces)
      .values({ id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` });
    await db.insert(projects).values({
      id: ids.project,
      workspaceId: ids.workspace,
      name: "Site",
      slug: "site",
      createdBy: ids.editor,
    });
    await db.insert(docs).values({ id: ids.projectDoc, kind: "project", ownerId: ids.project });
    await db.insert(docs).values({
      id: ids.pageDoc,
      kind: "page",
      ownerId: ids.project,
      parentDocId: ids.projectDoc,
    });
    await db.insert(projects).values({
      id: ids.lateProject,
      workspaceId: ids.workspace,
      name: "Late",
      slug: "late",
      createdBy: ids.editor,
    });
    await db.insert(docs).values({ id: ids.lateRoot, kind: "project", ownerId: ids.lateProject });
    await db.insert(docs).values({
      id: ids.lateDoc,
      kind: "page",
      ownerId: ids.project,
      parentDocId: ids.projectDoc,
    });
    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      WEB_URL: "http://localhost:5180",
      SESSION_COOKIE_SECURE: "false",
    });
  });

  // Every test starts from editors with fresh sessions and no override or lock.
  beforeEach(async () => {
    for (const who of USERS) await setRole(who, "editor");
    await db.delete(projectMembersOverride);
    const lifetime = {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    };
    for (const who of USERS) {
      sessions[who] = await createSession(redis, ids[who], lifetime);
      cookies[who] = `virta_session=${sessions[who]}`;
    }
  });

  afterEach(async () => {
    for (const socket of sockets) socket.destroy();
    sockets = [];
    await server.close();
    await testAccess.stop();
    await testLocks.stop();
    handled.clear();
    hooks.loading?.gate.open();
    hooks.stalling?.gate.open();
    delete hooks.loading;
    delete hooks.stalling;
  });

  afterAll(async () => {
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("cuts a removed member off: no more updates and no writes", async () => {
    await startServer();
    const editor = await open(openSocket("editor"), ids.projectDoc);
    const member = await open(openSocket("member"), ids.projectDoc);
    await write("member", member, ids.projectDoc, "before");
    expect(probe(ids.projectDoc, "before")).toBe("member");

    await setRole("member", null);
    await testAccess.publish({ workspaceId: ids.workspace, userId: ids.member });
    await waitFor(() => member.denied.length > 0, "the member's access is revoked");
    expect(member.denied).toEqual(["forbidden"]);
    await waitFor(() => !connectedUsers(ids.projectDoc).includes(ids.member), "connection closed");

    await write("editor", editor, ids.projectDoc, "after");
    member.doc.getMap("probe").set("late", "member");
    await pause(300);
    expect(member.doc.getMap("probe").get("after")).toBeUndefined();
    expect(probe(ids.projectDoc, "late")).toBeUndefined();
    expect(editor.doc.getMap("probe").get("late")).toBeUndefined();
  });

  it("keeps viewer share links outside collab authentication before and after revocation", async () => {
    await startServer();
    const token = randomUUID();
    const id = randomUUID();
    await db.insert(shareLinks).values({
      id,
      tokenHash: hashToken(token),
      projectId: ids.project,
      permission: "view",
      createdBy: ids.editor,
    });
    const attempt = async () => {
      const client = attach(openSocket("member", ""), ids.projectDoc, false, token);
      await waitFor(() => client.denied.includes("unauthenticated"), "share token denied");
      expect(client.authenticated).toBe(0);
    };
    await attempt();
    await db.update(shareLinks).set({ revokedAt: new Date() }).where(eq(shareLinks.id, id));
    await attempt();
  });

  it.each(["API token", "OAuth grant"])(
    "cuts off a revoked %s while the owner's independent session stays connected",
    async (credential) => {
      const agentToken = randomUUID();
      await startServer({ config: { COLLAB_AGENT_TOKEN: agentToken } });
      const tokenId = randomUUID();
      const sessionId = randomUUID();
      const { secret, hash } = generateAgentSessionSecret();
      const grantId = randomUUID();
      if (credential === "OAuth grant") {
        const scopes = ["read", "write"];
        await db.insert(oauthGrants).values({
          id: grantId,
          userId: ids.member,
          workspaceId: ids.workspace,
          clientId: "https://editor.example/client",
          clientName: "Editor",
          scopes,
          resource: "https://mcp.example/mcp",
        });
        await db.insert(oauthTokens).values({
          id: tokenId,
          grantId,
          kind: "access",
          scopes,
          hash: hashToken(randomUUID()),
          expiresAt: new Date(Date.now() + 3600000),
        });
      } else
        await db.insert(apiTokens).values({
          id: tokenId,
          userId: ids.member,
          workspaceId: ids.workspace,
          name: "Editor",
          scopes: ["read", "write"],
          hash: hashToken(randomUUID()),
          prefix: "test",
        });
      await db.insert(agentSessions).values({
        id: sessionId,
        projectId: ids.project,
        ...(credential === "OAuth grant" ? { grantId, tokenRowId: tokenId } : { tokenId }),
        clientName: "Editor",
        secretHash: hash,
      });
      const owner = await open(openSocket("member"), ids.projectDoc);
      const agent = attach(
        openSocket("member", ""),
        ids.projectDoc,
        false,
        agentCollabToken({ sessionId, sessionSecret: secret, agentToken }),
      );
      await waitFor(() => agent.provider.isSynced, "agent sync");
      agent.doc.getMap("probe").set("agent-before", true);
      await waitFor(() => owner.doc.getMap("probe").get("agent-before") === true, "agent write");
      if (credential === "OAuth grant")
        await db
          .update(oauthGrants)
          .set({ revokedAt: new Date() })
          .where(eq(oauthGrants.id, grantId));
      else
        await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, tokenId));
      await publishAndWait({ workspaceId: ids.workspace, userId: ids.member });
      await waitFor(() => agent.denied.includes("unauthenticated"), "agent revoked");
      await write("member", owner, ids.projectDoc, "after-revoke");
      agent.doc.getMap("probe").set("agent-after", true);
      await pause(300);
      expect(probe(ids.projectDoc, "agent-after")).toBeUndefined();
      expect(agent.doc.getMap("probe").get("after-revoke")).toBeUndefined();
      expect(owner.denied).toEqual([]);
    },
  );

  it("turns a downgraded editor read-only without reconnecting, and back when promoted", async () => {
    await startServer();
    const editor = await open(openSocket("editor"), ids.projectDoc);
    const memberSocket = openSocket("member");
    const member = await open(memberSocket, ids.projectDoc);
    expect(member.provider.authorizedScope).toBe("read-write");

    await setRole("member", "viewer");
    await testAccess.publish({ workspaceId: ids.workspace, userId: ids.member });
    await waitFor(() => member.access.length > 0, "the access message");
    expect(member.access).toEqual([{ type: "access", readOnly: true }]);

    await write("member", member, ids.projectDoc, "as-viewer");
    expect(probe(ids.projectDoc, "as-viewer")).toBeUndefined();
    await write("editor", editor, ids.projectDoc, "still-live");
    await waitFor(
      () => member.doc.getMap("probe").get("still-live") === "editor",
      "the viewer keeps receiving updates",
    );

    await setRole("member", "editor");
    await testAccess.publish({ userId: ids.member });
    await waitFor(() => member.access.length > 1, "the promotion");
    expect(member.access.at(-1)).toEqual({ type: "access", readOnly: false });
    // Same connection throughout: authenticated once, never denied, the socket never closed.
    expect(member.authenticated).toBe(1);
    expect(member.denied).toEqual([]);
    expect(memberSocket.closes()).toBe(0);
  });

  it("revokes write on a held page lock when an override restricts the holder", async () => {
    await startServer();
    await testLocks.registry.acquire(ids.project, ids.pageDoc, {
      actorId: ids.holder,
      actorKind: "user",
      actorName: "Holder",
    });
    const holder = await open(openSocket("holder"), ids.pageDoc);
    expect(holder.provider.authorizedScope).toBe("read-write");
    await write("holder", holder, ids.pageDoc, "locked-write");
    expect(probe(ids.pageDoc, "locked-write")).toBe("holder");

    await db
      .insert(projectMembersOverride)
      .values({ projectId: ids.project, userId: ids.holder, role: "viewer" });
    await testAccess.publish({ projectId: ids.project });
    await waitFor(() => holder.access.length > 0, "the access message");
    expect(holder.access).toEqual([{ type: "access", readOnly: true }]);
    await write("holder", holder, ids.pageDoc, "after-override");
    expect(probe(ids.pageDoc, "after-override")).toBeUndefined();
    expect(await testLocks.registry.get(ids.project, ids.pageDoc)).not.toBeNull();
  });

  it("closes the sockets of a session that logged out, subdocuments included", async () => {
    await startServer();
    const editor = await open(openSocket("editor"), ids.projectDoc);
    const socket = openSocket("member");
    const root = await open(socket, ids.projectDoc);
    const page = await open(socket, ids.pageDoc);
    const late = await open(socket, ids.lateDoc);
    // Another session of the same user stays open.
    const other = await createSession(redis, ids.member, {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    });
    const otherSession = await open(openSocket("member", `virta_session=${other}`), ids.projectDoc);

    // What the API's logout does: revoke the session, then publish for its user.
    expect(await revokeSession(redis, sessions.member)).toBe(ids.member);
    await testAccess.publish({ userId: ids.member });
    await waitFor(
      () => [root, page, late].every((client) => client.denied.length > 0),
      "logout reaches collab",
    );
    // Every document got its denial on the original WebSocket, before it was closed (an
    // automatic reconnection would be denied too, on a new transport).
    for (const client of [root, page, late]) {
      expect(client.denied[0]).toBe("unauthenticated");
      expect(client.deniedOn).toBe(0);
    }
    await waitFor(() => socket.closes() > 0, "the socket is closed");

    await write("editor", editor, ids.projectDoc, "after-logout");
    await waitFor(
      () => otherSession.doc.getMap("probe").get("after-logout") === "editor",
      "the other session keeps working",
    );
    expect(root.doc.getMap("probe").get("after-logout")).toBeUndefined();
    expect(otherSession.denied).toEqual([]);
  });

  describe("opening connections", () => {
    it("sends no state or awareness when an event arrives during authorization", async () => {
      await startServer();
      const editor = await open(openSocket("editor"), ids.projectDoc);
      editor.provider.setAwarenessField("cursor", "editor-cursor");
      await write("editor", editor, ids.projectDoc, "content");

      // Hold the member's authorization after its role was read, before it returns.
      const authorizing = barrier();
      let reached = false;
      const authorize = testLocks.locks.authorize.bind(testLocks.locks);
      testLocks.locks.authorize = async (context, connectionConfig) => {
        if (userOf(context) === ids.member) {
          reached = true;
          await authorizing.wait;
        }
        return authorize(context, connectionConfig);
      };
      const socket = openSocket("member");
      const member = attach(socket, ids.projectDoc);
      await waitFor(() => reached, "the member's authorization");
      await setRole("member", null);
      await publishAndWait({ workspaceId: ids.workspace, userId: ids.member });
      authorizing.open();

      await waitFor(() => member.denied.length > 0, "the member's access is denied");
      await pause(300);
      expect(member.denied).toEqual(["forbidden"]);
      expect(member.authenticated).toBe(0);
      expect(typesFor(socket, ids.projectDoc).filter((t) => STATE_TYPES.includes(t))).toEqual([]);
      expect(member.doc.getMap("probe").get("content")).toBeUndefined();
      expect(awareOf(member, "cursor")).toEqual([]);
    });

    it("sends no document state when an event arrives while the document loads", async () => {
      await startServer();
      hooks.loading = { docId: ids.lateDoc, reached: false, gate: barrier() };
      const socket = openSocket("member");
      const member = attach(socket, ids.lateDoc);
      await waitFor(() => hooks.loading?.reached === true, "the document load");
      await setRole("member", null);
      await publishAndWait({ workspaceId: ids.workspace, userId: ids.member });
      hooks.loading.gate.open();

      await waitFor(() => member.denied.length > 0, "the member's access is denied");
      await pause(300);
      expect(member.denied).toEqual(["forbidden"]);
      expect(typesFor(socket, ids.lateDoc).filter((t) => STATE_TYPES.includes(t))).toEqual([]);
      expect(member.doc.getMap("probe").get("loaded")).toBeUndefined();
    });

    it("holds one provider's connection without delaying another on the same document", async () => {
      let checking: ReturnType<typeof barrier> | null = null;
      const real = createAccessCheck(authDepsFrom(config, db, redis));
      const check: AccessCheck = async (context) => {
        if (checking) await checking.wait;
        return real(context);
      };
      await startServer({ check });
      const editor = await open(openSocket("editor"), ids.projectDoc);
      const socket = openSocket("member");
      const live = await open(socket, ids.projectDoc, true);

      const authorizing = barrier();
      let reached = false;
      const authorize = testLocks.locks.authorize.bind(testLocks.locks);
      testLocks.locks.authorize = async (context, connectionConfig) => {
        if (userOf(context) === ids.member) {
          reached = true;
          await authorizing.wait;
        }
        return authorize(context, connectionConfig);
      };
      const opening = attach(socket, ids.projectDoc, true);
      await waitFor(() => reached, "the second provider's authorization");
      const decision = barrier();
      checking = decision;
      await publishAndWait({ userId: ids.member });
      authorizing.open();

      // The opening connection waits for the delayed decision; the live one keeps receiving.
      await write("editor", editor, ids.projectDoc, "during");
      await waitFor(
        () => live.doc.getMap("probe").get("during") === "editor",
        "the live provider keeps receiving",
      );
      expect(opening.authenticated).toBe(0);
      expect(opening.provider.isSynced).toBe(false);

      checking = null;
      decision.open();
      await waitFor(() => opening.provider.isSynced, "the opening provider syncs");
      expect(opening.doc.getMap("probe").get("during")).toBe("editor");
      expect(opening.denied).toEqual([]);
      expect(live.denied).toEqual([]);
    });

    it("tells a connection downgraded while its document loads that it is read-only", async () => {
      let decided = 0;
      const real = createAccessCheck(authDepsFrom(config, db, redis));
      const check: AccessCheck = async (context) => {
        const verdict = await real(context);
        decided += 1;
        return verdict;
      };
      await startServer({ check });
      hooks.loading = { docId: ids.lateRoot, reached: false, gate: barrier() };
      const socket = openSocket("member");
      const member = attach(socket, ids.lateRoot);
      await waitFor(() => hooks.loading?.reached === true, "the document load");
      await waitFor(() => member.authenticated === 1, "the authentication reply");
      expect(member.provider.authorizedScope).toBe("read-write");
      await setRole("member", "viewer");
      await publishAndWait({ workspaceId: ids.workspace, userId: ids.member });
      // The downgrade is decided before Hocuspocus creates the connection.
      await waitFor(() => decided > 0, "the re-check");
      await pause(50);
      hooks.loading.gate.open();

      await waitFor(() => member.provider.isSynced, "the member syncs");
      await waitFor(() => member.access.length > 0, "the access message");
      expect(member.access).toEqual([{ type: "access", readOnly: true }]);
      await write("member", member, ids.lateRoot, "as-viewer");
      expect(probe(ids.lateRoot, "as-viewer")).toBeUndefined();
      expect(member.authenticated).toBe(1);
      expect(socket.closes()).toBe(0);
    });

    it("lets the connection through once the new check allows it", async () => {
      await startServer();
      hooks.loading = { docId: ids.lateDoc, reached: false, gate: barrier() };
      const member = attach(openSocket("member"), ids.lateDoc);
      await waitFor(() => hooks.loading?.reached === true, "the document load");
      await publishAndWait({ userId: ids.member });
      hooks.loading.gate.open();
      await waitFor(() => member.provider.isSynced, "the member syncs");
      expect(member.doc.getMap("probe").get("loaded")).toBe("secret");
      expect(member.denied).toEqual([]);
    });
  });

  it("answers nothing queued on a revoked connection and ignores its awareness", async () => {
    await startServer();
    const editor = await open(openSocket("editor"), ids.projectDoc);
    const socket = openSocket("member");
    const member = await open(socket, ids.projectDoc);

    // Stall the member's next message so later ones queue up behind it on the server.
    hooks.stalling = { who: ids.member, reached: 0, gate: barrier() };
    member.provider.setAwarenessField("secret", "first");
    await waitFor(() => (hooks.stalling?.reached ?? 0) > 0, "the stalled message");
    member.provider.setAwarenessField("secret", "second");
    member.provider.forceSync();
    await pause(100);

    await setRole("member", null);
    await testAccess.publish({ workspaceId: ids.workspace, userId: ids.member });
    await waitFor(() => member.denied.length > 0, "the member's access is revoked");
    hooks.stalling.gate.open();
    await write("editor", editor, ids.projectDoc, "after");
    await pause(300);

    expect(member.denied).toEqual(["forbidden"]);
    expect(typesFor(socket, ids.projectDoc, member.deniedAt)).toEqual([CLOSE]);
    expect(awareOf(editor, "secret")).toEqual([]);
    expect(member.doc.getMap("probe").get("after")).toBeUndefined();
  });

  it("never handles queued frames of a revoked connection nor sends its in-flight sync reply", async () => {
    await startServer();
    const socket = openSocket("member");
    const member = await open(socket, ids.projectDoc);
    const handledBefore = handledBy("member", ids.projectDoc);

    // The in-flight frame is a sync request: its reply would carry the document state.
    hooks.stalling = { who: ids.member, reached: 0, gate: barrier() };
    member.provider.forceSync();
    await waitFor(() => (hooks.stalling?.reached ?? 0) > 0, "the stalled sync request");
    member.provider.setAwarenessField("secret", "queued");
    member.provider.forceSync();
    await pause(100);

    await setRole("member", null);
    await testAccess.publish({ workspaceId: ids.workspace, userId: ids.member });
    await waitFor(() => member.denied.length > 0, "the member's access is revoked");
    hooks.stalling.gate.open();
    await waitFor(
      () => handledBy("member", ids.projectDoc) > handledBefore,
      "the in-flight frame completes",
    );
    await pause(300);

    expect(hooks.stalling.reached).toBe(1);
    expect(handledBy("member", ids.projectDoc)).toBe(handledBefore + 1);
    expect(typesFor(socket, ids.projectDoc, member.deniedAt)).toEqual([CLOSE]);
  });

  describe("check scheduling", () => {
    it("revokes despite slow checks and a continuous stream of events", async () => {
      const real = createAccessCheck(authDepsFrom(config, db, redis));
      const check: AccessCheck = async (context) => {
        await pause(150);
        return real(context);
      };
      await startServer({ check });
      const member = await open(openSocket("member"), ids.projectDoc);

      let publishing = true;
      const storm = (async () => {
        while (publishing) {
          await testAccess.publish({ userId: ids.member });
          await pause(20);
        }
      })();
      try {
        await pause(200);
        await setRole("member", null);
        await waitFor(() => member.denied.length > 0, "the revocation", 3000);
      } finally {
        publishing = false;
        await storm;
      }
      expect(member.denied).toEqual(["forbidden"]);
    });

    it("closes a connection whose access cannot be re-verified before the deadline", async () => {
      let hanging = false;
      const real = createAccessCheck(authDepsFrom(config, db, redis));
      const check: AccessCheck = (context) =>
        hanging ? new Promise<never>(() => undefined) : real(context);
      await startServer({ intervalMs: SHORT_PERIODIC_MS, deadlineMs: 500, check });
      const socket = openSocket("member");
      const member = await open(socket, ids.projectDoc);
      await pause(300);
      expect(socket.closes()).toBe(0);

      hanging = true;
      const since = Date.now();
      await waitFor(() => socket.closes() > 0, "the socket is closed", 3000);
      expect(Date.now() - since).toBeGreaterThanOrEqual(300);
      expect(member.denied).toEqual([]);
    });

    it("re-checks only the connections an event names", async () => {
      let calls = 0;
      const real = createAccessCheck(authDepsFrom(config, db, redis));
      const check: AccessCheck = (context) => {
        calls += 1;
        return real(context);
      };
      await startServer({ check });
      await open(openSocket("editor"), ids.projectDoc);
      await open(openSocket("member"), ids.projectDoc);

      await publishAndWait({ workspaceId: ids.otherWorkspace });
      await publishAndWait({ projectId: ids.otherProject });
      await publishAndWait({ userId: randomUUID() });
      await pause(200);
      expect(calls).toBe(0);

      await publishAndWait({ userId: ids.member });
      await waitFor(() => calls === 1, "the member's re-check");
      await publishAndWait({ workspaceId: ids.workspace });
      await waitFor(() => calls === 3, "the workspace's re-checks");
      await pause(200);
      expect(calls).toBe(3);
    });

    it("caps the number of checks running at once", async () => {
      let running = 0;
      let peak = 0;
      let calls = 0;
      const real = createAccessCheck(authDepsFrom(config, db, redis));
      const check: AccessCheck = async (context) => {
        calls += 1;
        running += 1;
        peak = Math.max(peak, running);
        try {
          await pause(100);
          return await real(context);
        } finally {
          running -= 1;
        }
      };
      await startServer({ check, maxConcurrentChecks: 2 });
      const lifetime = {
        ttlSeconds: config.SESSION_TTL_SECONDS,
        absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
      };
      for (let i = 0; i < 6; i++) {
        const session = await createSession(redis, ids.member, lifetime);
        await open(openSocket("member", `virta_session=${session}`), ids.projectDoc);
      }

      await publishAndWait({ userId: ids.member });
      await waitFor(() => calls === 6 && running === 0, "every re-check");
      expect(peak).toBe(2);
    });
  });

  describe("periodic re-check", () => {
    it("does not keep an idle socket's session alive", async () => {
      const ttlSeconds = 2;
      await startServer({
        intervalMs: SHORT_PERIODIC_MS,
        config: { SESSION_TTL_SECONDS: ttlSeconds },
      });
      const session = await createSession(redis, ids.member, {
        ttlSeconds,
        absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
      });
      const socket = openSocket("member", `virta_session=${session}`);
      const member = await open(socket, ids.projectDoc);
      const opened = Date.now();
      // Nothing is sent on the socket: the session expires through its Redis TTL alone.
      await waitFor(() => member.denied.length > 0, "the session expires", 8000);
      expect(Date.now() - opened).toBeGreaterThanOrEqual(1000);
      expect(member.denied[0]).toBe("unauthenticated");
      await waitFor(() => socket.closes() > 0, "the socket is closed");
      expect(await redis.exists(`session:${hashToken(session)}`)).toBe(0);
    });

    it("closes the connection of an expired session without any event", async () => {
      await startServer({ intervalMs: SHORT_PERIODIC_MS });
      const socket = openSocket("member");
      const member = await open(socket, ids.projectDoc);
      // Redis drops an expired session key silently: nobody publishes anything.
      await redis.del(`session:${hashToken(sessions.member)}`);
      await waitFor(() => member.denied.length > 0, "the periodic re-check");
      expect(member.denied[0]).toBe("unauthenticated");
      await waitFor(() => socket.closes() > 0, "the socket is closed");
    });

    it("catches a role change made without an event", async () => {
      await startServer({ intervalMs: SHORT_PERIODIC_MS });
      const member = await open(openSocket("member"), ids.projectDoc);
      const removed = await open(openSocket("holder"), ids.projectDoc);
      await setRole("member", "viewer");
      await setRole("holder", null);
      await waitFor(() => member.access.length > 0 && removed.denied.length > 0, "re-check");
      expect(member.access).toEqual([{ type: "access", readOnly: true }]);
      expect(removed.denied).toEqual(["forbidden"]);
      await write("member", member, ids.projectDoc, "silent");
      expect(probe(ids.projectDoc, "silent")).toBeUndefined();
    });

    it("fails closed when access cannot be verified repeatedly", async () => {
      let failing = false;
      const real = createAccessCheck(authDepsFrom(config, db, redis));
      const check: AccessCheck = (context) =>
        failing ? Promise.reject(new Error("database unavailable")) : real(context);
      await startServer({ intervalMs: SHORT_PERIODIC_MS, maxFailures: 3, check });
      const socket = openSocket("member");
      const member = await open(socket, ids.projectDoc);
      await pause(SHORT_PERIODIC_MS * 2);
      expect(socket.closes()).toBe(0);

      failing = true;
      await waitFor(() => socket.closes() > 0, "the socket is closed");
      expect(member.denied).toEqual([]);
    });
  });
});
