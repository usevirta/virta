import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  createServer as createTcpServer,
  connect as tcpConnect,
  type AddressInfo,
  type Socket,
} from "node:net";
import { resolve } from "node:path";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { loadConfig, type Config } from "@virta/collab/config";
import { createPersistence, type Persistence } from "@virta/collab/persistence";
import { createCollabServer, type CollabServer } from "@virta/collab/server";
import { startTestAccess } from "@virta/collab/testing/test-access";
import { startTestLocks } from "@virta/collab/testing/test-locks";
import { restoreVersion, startRestoreResponder } from "@virta/collab/versions/restore";
import {
  createProjectDoc,
  projectDoc,
  addPage,
  newId,
  DocId,
  createPageSourceDoc,
  CURRENT_SCHEMA_VERSION,
  documentName,
  type McpScope,
} from "@virta/schema";
import { agentCollabToken, generateAgentSessionSecret } from "@virta/schema/agent-sessions";
import {
  agentSessions,
  apiTokens,
  auditLog,
  createDb,
  docs,
  docUpdates,
  libraries,
  oauthGrants,
  oauthTokens,
  projectMembersOverride,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { restoreKeys, RestoreReply } from "@virta/schema/db/restore-request";
import { readPeers } from "@virta/schema/presence";
import { createSession } from "@virta/schema/session";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { z } from "zod";
import { createBearerAuthenticate } from "../auth";
import { registerPageReads } from "../tools/read/page";
import { registerTokenTools } from "../tools/read/tokens";
import { defineTool, ToolRegistry, type McpActor } from "../tools/registry";
import { registerTokenWrites } from "../tools/write/tokens";
import { registerVersionWrites } from "../tools/write/version";
import { AgentSessions } from "./agent-session";
import { AgentCollabClient, type AgentCollabOptions } from "./collab-client";
import { CallRateLimiter, type RateLimitLog } from "./rate-limit";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { LockRegistry } from "@virta/schema/lock-registry";
import type { IncomingMessage } from "node:http";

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

const WEB_URL = "http://localhost:5180";
const SERVICE_TOKEN = "service-token-for-agent-session-integration-tests";
const AGENT_TOKEN = "agent-token-for-agent-session-integration-tests";
const RECHECK_MS = 250;

async function waitFor(check: () => boolean | Promise<boolean>, label: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const errorCode = (result: CallToolResult) =>
  (result.structuredContent as { code?: string } | undefined)?.code;

describe("agent sessions as multiplayer actors", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const providers: HocuspocusProvider[] = [];
  const rateLogs: Parameters<RateLimitLog>[0][] = [];
  let db: Db;
  let config: Config;
  let server: CollabServer;
  let persistence: Persistence;
  let testLocks: Awaited<ReturnType<typeof startTestLocks>>;
  let testAccess: Awaited<ReturnType<typeof startTestAccess>>;
  let url: string;
  let cookie = "";

  const ids = {
    user: randomUUID(),
    workspace: randomUUID(),
    project: randomUUID(),
    projectDoc: randomUUID(),
    token: randomUUID(),
    otherToken: randomUUID(),
    // Never revoked: the tests after the revocation one use it.
    liveToken: randomUUID(),
    object: randomUUID(),
    pageDoc: randomUUID(),
  };
  const actor = (
    credentialId: string,
    credentialKind: McpActor["credentialKind"] = "api_token",
  ): McpActor => ({
    userId: ids.user,
    workspaceId: ids.workspace,
    scopes: ["read", "write", "lock"],
    credentialId,
    credentialKind,
    clientName: "Desk Agent",
  });
  /** Collab options of every session started, secrets included (the MCP side only). */
  const opened: AgentCollabOptions[] = [];
  const allSessions: AgentSessions[] = [];

  /** A tool that writes into the project document and one that locks an object, as later tools will. */
  const tools = (registry: ToolRegistry) =>
    registry
      .register(
        defineTool({
          name: "test.write",
          title: "Write",
          description: "Sets a key in the project document",
          input: z.object({ projectId: z.string(), value: z.string() }),
          permission: "write",
          handler: async ({ projectId, value }, { session }) => {
            const agent = await session(projectId);
            await agent.transact(ids.projectDoc, (doc) => {
              doc.getMap("agent").set("value", value);
            });
            return {
              content: [{ type: "text", text: agent.id }],
              structuredContent: { id: agent.id },
            };
          },
        }),
      )
      .register(
        defineTool({
          name: "test.lock",
          title: "Lock",
          description: "Locks an object",
          input: z.object({ projectId: z.string(), objectId: z.string() }),
          permission: "lock",
          handler: async ({ projectId, objectId }, { session }) => {
            const agent = await session(projectId);
            await agent.lock(objectId);
            return {
              content: [{ type: "text", text: agent.id }],
              structuredContent: { id: agent.id },
            };
          },
        }),
      )
      .register(
        defineTool({
          name: "test.writePage",
          title: "Write a page",
          description: "Sets a key in a page source, under its lock",
          input: z.object({ projectId: z.string(), value: z.string() }),
          permission: "write",
          handler: async ({ projectId, value }, { session }) => {
            const agent = await session(projectId);
            await agent.transact(
              ids.pageDoc,
              (doc) => {
                doc.getMap("page").set("value", value);
              },
              { objectId: ids.pageDoc },
            );
            return {
              content: [{ type: "text", text: agent.id }],
              structuredContent: { id: agent.id },
            };
          },
        }),
      );

  function makeSessions(
    idleMs = 60_000,
    options: { collabUrl?: string; heartbeatMs?: number; locks?: LockRegistry } = {},
  ) {
    const sessions = new AgentSessions({
      db,
      locks: options.locks ?? testLocks.registry,
      redis,
      redisPrefix: config.REDIS_KEY_PREFIX,
      collab: { url: options.collabUrl ?? url, agentToken: AGENT_TOKEN },
      idleMs,
      ...(options.heartbeatMs ? { heartbeatMs: options.heartbeatMs } : {}),
      connect: (collab) => {
        opened.push(collab);
        return AgentCollabClient.connect(collab);
      },
    });
    allSessions.push(sessions);
    return sessions;
  }

  const sessionIdOf = (result: CallToolResult) => (result.structuredContent as { id: string }).id;

  /** An OAuth grant with one access token (its row id is what sessions bind to). */
  async function oauthCredential(
    grantScopes: McpScope[],
    tokenScopes: McpScope[] = grantScopes,
  ): Promise<{ grantId: string; tokenRowId: string; actor: McpActor }> {
    const [grant] = await db
      .insert(oauthGrants)
      .values({
        userId: ids.user,
        workspaceId: ids.workspace,
        clientId: "https://client.example/metadata.json",
        clientName: "Desk Agent",
        scopes: grantScopes,
        resource: "http://localhost:3103/mcp",
      })
      .returning({ id: oauthGrants.id });
    if (!grant) throw new Error("grant not inserted");
    const tokenRowId = await accessToken(grant.id, tokenScopes);
    return {
      grantId: grant.id,
      tokenRowId,
      actor: { ...actor(grant.id, "oauth"), scopes: tokenScopes, tokenRowId },
    };
  }

  async function accessToken(grantId: string, scopes: McpScope[]): Promise<string> {
    const [row] = await db
      .insert(oauthTokens)
      .values({
        grantId,
        kind: "access",
        hash: `hash-${randomUUID()}`,
        scopes,
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning({ id: oauthTokens.id });
    if (!row) throw new Error("token not inserted");
    return row.id;
  }

  const isEnded = async (sessionId: string) => {
    const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
    return row?.endedAt !== null;
  };

  /** Opens a document with a raw provider token: "synced" or the refusal reason. */
  async function tryToken(token: string, docId: string = ids.projectDoc): Promise<string> {
    const provider = new HocuspocusProvider({
      websocketProvider: new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: WebSocket }),
      name: documentName(docId),
      document: new Y.Doc(),
      token,
    });
    providers.push(provider);
    let outcome: string | null = null;
    provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
      outcome = reason;
    });
    provider.attach();
    await waitFor(() => provider.isSynced || outcome !== null, "token outcome");
    return outcome ?? "synced";
  }

  /** A TCP relay to the collab server whose connections the test can cut. */
  async function relay() {
    const sockets = new Set<Socket>();
    const target = new URL(url);
    const server = createTcpServer((client) => {
      const upstream = tcpConnect(Number(target.port), target.hostname);
      sockets.add(client).add(upstream);
      client.pipe(upstream).pipe(client);
      const drop = () => {
        client.destroy();
        upstream.destroy();
      };
      client.on("error", drop).on("close", drop);
      upstream.on("error", drop).on("close", drop);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return {
      url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`,
      cut: () => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
      },
      close: () => new Promise<void>((done) => server.close(() => done())),
    };
  }

  async function connectWeb(): Promise<HocuspocusProvider> {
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
    await waitFor(() => provider.isSynced, "web sync");
    return provider;
  }

  const agentPeers = (provider: HocuspocusProvider) => {
    const awareness = provider.awareness;
    if (!awareness) return [];
    return readPeers(awareness.getStates(), awareness.clientID).filter(
      (peer) => peer.actor.kind === "agent",
    );
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();

    await db.insert(users).values({ id: ids.user, email: `${ids.user}@example.com`, name: "Maya" });
    await db
      .insert(workspaces)
      .values({ id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: ids.workspace, userId: ids.user, role: "editor" });
    await db.insert(projects).values({
      id: ids.project,
      workspaceId: ids.workspace,
      name: "Site",
      slug: "site",
      createdBy: ids.user,
    });
    await db.insert(docs).values({ id: ids.projectDoc, kind: "project", ownerId: ids.project });
    await db.insert(docs).values({
      id: ids.pageDoc,
      kind: "page",
      ownerId: ids.project,
      parentDocId: ids.projectDoc,
    });
    await db.insert(apiTokens).values(
      [ids.token, ids.otherToken, ids.liveToken].map((id) => ({
        id,
        userId: ids.user,
        workspaceId: ids.workspace,
        name: "Desk Agent",
        scopes: ["read", "write", "lock"],
        hash: `hash-${id}`,
      })),
    );

    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      WEB_URL,
      SESSION_COOKIE_SECURE: "false",
      COLLAB_SERVICE_TOKEN: SERVICE_TOKEN,
      COLLAB_AGENT_TOKEN: AGENT_TOKEN,
    });
    cookie = `virta_session=${await createSession(redis, ids.user, {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    })}`;
    testLocks = await startTestLocks(redis);
    testAccess = await startTestAccess(
      redis,
      { config, db, locks: testLocks.locks },
      { intervalMs: RECHECK_MS },
    );
    persistence = createPersistence({
      db,
      flushIntervalMs: 50,
      flushMaxUpdates: 100,
      log: () => undefined,
    });
    server = createCollabServer({
      config,
      db,
      redis,
      locks: testLocks.locks,
      access: testAccess.access,
      extensions: [persistence],
      refuseOnArrival: (data) => persistence.refusal(data),
    });
    const { port } = await server.listen(0, "127.0.0.1");
    url = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    // Sessions a failed test left open end before the stores go away.
    await Promise.allSettled(allSessions.map((sessions) => sessions.closeAll()));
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

  it("shows the agent to web clients, records its writes as the agent and audits them", async () => {
    const sessions = makeSessions();
    const registry = tools(new ToolRegistry({ sessions }));
    const web = await connectWeb();

    const result = await registry.call(
      "test.write",
      { projectId: ids.project, value: "from the agent" },
      actor(ids.token),
    );
    expect(result.isError).toBeFalsy();
    const sessionId = (result.structuredContent as { id: string }).id;

    await waitFor(() => agentPeers(web).length === 1, "agent presence");
    expect(agentPeers(web)[0]?.actor).toMatchObject({
      id: sessionId,
      kind: "agent",
      name: "Desk Agent · Maya",
      color: "agent",
    });
    await waitFor(
      () => web.document.getMap("agent").get("value") === "from the agent",
      "agent write reaching the web client",
    );

    const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
    expect(row).toMatchObject({
      tokenId: ids.token,
      grantId: null,
      projectId: ids.project,
      clientName: "Desk Agent",
      endedAt: null,
    });
    await waitFor(async () => {
      const persisted = await db
        .select({ actorId: docUpdates.actorId, actorKind: docUpdates.actorKind })
        .from(docUpdates)
        .where(and(eq(docUpdates.docId, ids.projectDoc), eq(docUpdates.actorKind, "agent")));
      return persisted.some((update) => update.actorId === sessionId);
    }, "persisted agent update");

    // A second call in the same project reuses the session.
    const again = await registry.call(
      "test.write",
      { projectId: ids.project, value: "again" },
      actor(ids.token),
    );
    expect((again.structuredContent as { id: string }).id).toBe(sessionId);

    const audit = await db
      .select({ action: auditLog.action, actorKind: auditLog.actorKind, target: auditLog.target })
      .from(auditLog)
      .where(eq(auditLog.actorId, sessionId));
    expect(audit).toEqual(
      expect.arrayContaining([
        { action: "agent.session_start", actorKind: "agent", target: ids.project },
        { action: "agent.action", actorKind: "agent", target: "test.write" },
      ]),
    );

    await sessions.closeAll();
    await waitFor(() => agentPeers(web).length === 0, "agent presence removed");
    const [ended] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
    expect(ended?.endedAt).not.toBeNull();
  });

  it("holds locks as the agent and releases them when the session goes idle", async () => {
    const sessions = makeSessions(300);
    const registry = tools(new ToolRegistry({ sessions }));
    const result = await registry.call(
      "test.lock",
      { projectId: ids.project, objectId: ids.object },
      actor(ids.token),
    );
    expect(result.isError).toBeFalsy();
    const sessionId = (result.structuredContent as { id: string }).id;
    expect(await testLocks.registry.get(ids.project, ids.object)).toMatchObject({
      actorId: sessionId,
      actorKind: "agent",
      actorName: "Desk Agent · Maya",
    });

    await waitFor(async () => {
      const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
      return row?.endedAt !== null;
    }, "session ended after idle");
    expect(await testLocks.registry.get(ids.project, ids.object)).toBeNull();
    let end: { meta: Record<string, unknown> } | undefined;
    await waitFor(async () => {
      [end] = await db
        .select({ meta: auditLog.meta })
        .from(auditLog)
        .where(and(eq(auditLog.actorId, sessionId), eq(auditLog.action, "agent.session_end")));
      return end !== undefined;
    }, "session end audited");
    expect(end?.meta).toMatchObject({ reason: "idle", userId: ids.user });
  });

  it("refuses calls over the rate limit with an error and logs them", async () => {
    const sessions = makeSessions();
    const limiter = new CallRateLimiter(redis, (entry) => rateLogs.push(entry), {
      credential: {
        read: { limit: 100, windowSeconds: 60 },
        write: { limit: 100, windowSeconds: 60 },
      },
      session: { read: { limit: 100, windowSeconds: 60 }, write: { limit: 2, windowSeconds: 60 } },
    });
    const registry = tools(new ToolRegistry({ sessions, limiter }));
    const call = (value: string) =>
      registry.call("test.write", { projectId: ids.project, value }, actor(ids.otherToken));

    expect((await call("one")).isError).toBeFalsy();
    expect((await call("two")).isError).toBeFalsy();
    const refused = await call("three");
    expect(refused.isError).toBe(true);
    expect(errorCode(refused)).toBe("rate_limited");
    expect(rateLogs).toEqual([
      expect.objectContaining({
        level: "warn",
        message: "MCP rate limit exceeded",
        scope: "session",
        kind: "write",
        credentialId: ids.otherToken,
      }),
    ]);
    await sessions.closeAll();
  });

  it("ends the session when its credential is revoked", async () => {
    const sessions = makeSessions();
    const registry = tools(new ToolRegistry({ sessions }));
    const result = await registry.call(
      "test.write",
      { projectId: ids.project, value: "before revocation" },
      actor(ids.token),
    );
    const sessionId = (result.structuredContent as { id: string }).id;

    await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, ids.token));
    await testAccess.publish({ userId: ids.user });
    await waitFor(async () => {
      const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
      return row?.endedAt !== null;
    }, "session ended after revocation");
    await sessions.closeAll();
  });
  it("opens collab only with the agent credential plus the session's own secret", async () => {
    const sessions = makeSessions();
    const registry = tools(new ToolRegistry({ sessions }));
    const first = sessionIdOf(
      await registry.call(
        "test.write",
        { projectId: ids.project, value: "a" },
        actor(ids.liveToken),
        undefined,
        "client-a",
      ),
    );
    const second = sessionIdOf(
      await registry.call(
        "test.write",
        { projectId: ids.project, value: "b" },
        actor(ids.liveToken),
        undefined,
        "client-b",
      ),
    );
    const own = opened.find((options) => options.sessionId === first);
    const other = opened.find((options) => options.sessionId === second);
    if (!own || !other) throw new Error("sessions not captured");
    const token = (sessionId: string, sessionSecret: string, agentToken = AGENT_TOKEN) =>
      agentCollabToken({ sessionId, sessionSecret, agentToken });

    expect(await tryToken(token(first, own.sessionSecret))).toBe("synced");
    // The service token is not an agent credential, and the agent credential is not a service one.
    expect(await tryToken(token(first, own.sessionSecret, SERVICE_TOKEN))).toBe("unauthenticated");
    expect(await tryToken(AGENT_TOKEN)).toBe("unauthenticated");
    // One session's secret does not open another session.
    expect(await tryToken(token(second, own.sessionSecret))).toBe("unauthenticated");
    // The session id published in presence is useless without the secret.
    expect(await tryToken(token(first, generateAgentSessionSecret().secret))).toBe(
      "unauthenticated",
    );
    await sessions.closeAll();
  });

  it("keeps clients sharing a credential apart, and ends a client's sessions with it", async () => {
    const sessions = makeSessions();
    const registry = tools(new ToolRegistry({ sessions }));
    const call = (client: string | null) =>
      registry.call(
        "test.write",
        { projectId: ids.project, value: client ?? "-" },
        actor(ids.liveToken),
        undefined,
        client,
      );
    const a = sessionIdOf(await call("client-a"));
    const b = sessionIdOf(await call("client-b"));
    expect(a).not.toBe(b);
    expect(sessionIdOf(await call("client-a"))).toBe(a);

    await sessions.endClientSession("client-a");
    expect(await isEnded(a)).toBe(true);
    expect(await isEnded(b)).toBe(false);
    expect(sessionIdOf(await call("client-a"))).not.toBe(a);
    await sessions.closeAll();
  });

  it("denies private project and foreign workspace drafts in MCP and collab", async () => {
    const sessions = makeSessions();
    const registry = new ToolRegistry({ sessions });
    registerTokenTools(registry);
    registerTokenWrites(registry, { db });
    const { actor: who, grantId, tokenRowId } = await oauthCredential(["read", "library"]);
    const other = randomUUID();
    const projectId = randomUUID();
    const foreign = randomUUID();
    await db.insert(users).values({ id: other, email: other + "@example.com", name: "Owner" });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: ids.workspace, userId: other, role: "admin" });
    await db.insert(projects).values({
      id: projectId,
      workspaceId: ids.workspace,
      name: "Private",
      slug: "private",
      createdBy: other,
    });
    await db.insert(workspaces).values({ id: foreign, name: "Other", slug: "other" });
    // The user can edit in both workspaces, but this grant belongs to only one.
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: foreign, userId: ids.user, role: "editor" });
    for (const [scope, workspaceId, code] of [
      ["project", ids.workspace, "not_found"],
      ["workspace", foreign, "forbidden"],
    ] as const) {
      const libraryId = randomUUID();
      const docId = randomUUID();
      await db.insert(docs).values({ id: docId, kind: "library", ownerId: libraryId });
      await db.insert(libraries).values({
        id: libraryId,
        scope,
        workspaceId,
        projectId: scope === "project" ? projectId : null,
        name: "Kit",
        docId,
      });
      expect(errorCode(await registry.call("tokens.get", { libraryId }, who))).toBe(code);
      const operation = { action: "collection.create", name: "Brand" };
      expect(errorCode(await registry.call("tokens.update", { libraryId, operation }, who))).toBe(
        code,
      );

      const sessionId = randomUUID();
      const { secret, hash } = generateAgentSessionSecret();
      await db.insert(agentSessions).values({
        id: sessionId,
        libraryId,
        grantId,
        tokenRowId,
        clientName: "Studio",
        secretHash: hash,
      });
      const token = agentCollabToken({ sessionId, sessionSecret: secret, agentToken: AGENT_TOKEN });
      expect(await tryToken(token, docId)).toBe("unauthenticated");
    }
    await sessions.closeAll();
  });

  it("enforces one target and releases library locks on grant revocation", async () => {
    const sessions = makeSessions(60000, { heartbeatMs: 100 });
    const { actor: who, grantId } = await oauthCredential(["read", "library", "lock"]);
    const libraryId = ids.project;
    const docId = randomUUID();
    const objectId = randomUUID();
    await db.insert(docs).values({ id: docId, kind: "library", ownerId: libraryId });
    await db.insert(libraries).values({
      id: libraryId,
      scope: "workspace",
      workspaceId: ids.workspace,
      docId,
      name: "Kit",
      prefix: "kit",
    });
    const row = { grantId, clientName: "Studio" };
    await expect(db.insert(agentSessions).values(row)).rejects.toThrow();
    await expect(
      db.insert(agentSessions).values({ ...row, projectId: ids.project, libraryId }),
    ).rejects.toThrow();
    const project = await sessions.forProject(who, ids.project);
    const draft = await sessions.forTarget(who, { libraryId });
    expect(draft.id).not.toBe(project.id);
    expect(draft.rootDocId).toBe(docId);
    await draft.lock(objectId);
    expect(await testLocks.registry.get(libraryId, objectId)).toMatchObject({
      actorKind: "agent",
      actorId: draft.id,
    });
    await db.update(oauthGrants).set({ revokedAt: new Date() }).where(eq(oauthGrants.id, grantId));
    await waitFor(
      async () => (await testLocks.registry.get(libraryId, objectId)) === null,
      "revoked library lock",
    );
    await sessions.closeAll();
  });

  it("locks only with edit permission on the project, and lets go when it is lost", async () => {
    const sessions = makeSessions(60_000, { heartbeatMs: 100 });
    const registry = tools(new ToolRegistry({ sessions }));
    const lock = (objectId: string) =>
      registry.call("test.lock", { projectId: ids.project, objectId }, actor(ids.otherToken));
    const objectId = randomUUID();
    expect((await lock(objectId)).isError).toBeFalsy();

    // A workspace editor restricted to viewer on this project.
    await db
      .insert(projectMembersOverride)
      .values({ projectId: ids.project, userId: ids.user, role: "viewer" });
    try {
      await waitFor(
        async () => (await testLocks.registry.get(ids.project, objectId)) === null,
        "lock released after losing edit permission",
      );
      const refused = await lock(randomUUID());
      expect(errorCode(refused)).toBe("forbidden");
    } finally {
      await db
        .delete(projectMembersOverride)
        .where(eq(projectMembersOverride.projectId, ids.project));
    }
    await sessions.closeAll();
  });

  it("immediately transacts on a page source released by a read on the same socket", async () => {
    const sessions = makeSessions();
    try {
      const agent = await sessions.forProject(actor(ids.liveToken), ids.project);
      const id = ids.pageDoc;
      await agent.lock(id);
      const before = await agent.read(id, (doc) => doc.getText("html").toJSON());
      await agent.transact(
        id,
        (doc) => {
          doc.getText("html").insert(0, "<p>Reopened</p>");
        },
        { objectId: id },
      );
      expect(await agent.read(id, (doc) => doc.getText("html").toJSON())).toBe(
        `<p>Reopened</p>${before}`,
      );
    } finally {
      await sessions.closeAll();
    }
  });

  it("drops a write refused after the lock was lost, then reads the server's copy", async () => {
    const sessions = makeSessions();
    const registry = tools(new ToolRegistry({ sessions }));
    const writePage = (value: string) =>
      registry.call("test.writePage", { projectId: ids.project, value }, actor(ids.liveToken));
    const locked = await registry.call(
      "test.lock",
      { projectId: ids.project, objectId: ids.pageDoc },
      actor(ids.liveToken),
    );
    const sessionId = sessionIdOf(locked);
    expect((await writePage("kept")).isError).toBeFalsy();

    // An admin takes the lock away and a person takes it.
    await testLocks.registry.forceRelease(ids.project, ids.pageDoc, ids.user);
    const noa = await testLocks.registry.acquire(ids.project, ids.pageDoc, {
      actorId: ids.user,
      actorKind: "user",
      actorName: "Noa",
    });
    let refused: CallToolResult | undefined;
    let attempt = 0;
    await waitFor(async () => {
      attempt += 1;
      refused = await writePage(`refused-${String(attempt)}`);
      return refused.isError === true;
    }, "write refused");
    expect(refused?.structuredContent).toMatchObject({ code: "locked", holder: "Noa" });
    // The refused change was discarded: the session reads the server's copy again.
    const session = await sessions.forProject(actor(ids.liveToken), ids.project);
    expect(session.id).toBe(sessionId);
    const page = await session.doc(ids.pageDoc);
    expect(page.getMap("page").get("value")).not.toBe(`refused-${String(attempt)}`);
    await testLocks.registry.release(ids.project, ids.pageDoc, ids.user, noa.token);
    await sessions.closeAll();
  });

  it("takes no lock once the session is ending, and drains one being acquired", async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    let acquireStarted = false;
    const registry = testLocks.registry;
    const slowLocks = Object.assign(Object.create(registry) as LockRegistry, {
      acquire: async (...args: Parameters<LockRegistry["acquire"]>) => {
        acquireStarted = true;
        await gate;
        return registry.acquire(...args);
      },
    });
    const sessions = makeSessions(60_000, { locks: slowLocks });
    const session = await sessions.forProject(actor(ids.liveToken), ids.project);
    const objectId = randomUUID();
    const acquiring = session.lock(objectId);
    acquiring.catch(() => undefined);
    await waitFor(() => acquireStarted, "acquisition in flight");
    const ending = session.end("idle");
    open();
    await expect(acquiring).rejects.toMatchObject({ code: "conflict" });
    await ending;
    expect(await registry.get(ids.project, objectId)).toBeNull();
    await expect(session.lock(randomUUID())).rejects.toMatchObject({ code: "conflict" });
    await sessions.closeAll();
  });

  it("ends the session at the first collab disconnect; the next call starts a new one", async () => {
    const link = await relay();
    const sessions = makeSessions(60_000, { collabUrl: link.url });
    const registry = tools(new ToolRegistry({ sessions }));
    const objectId = randomUUID();
    const first = sessionIdOf(
      await registry.call("test.lock", { projectId: ids.project, objectId }, actor(ids.liveToken)),
    );
    link.cut();
    await waitFor(() => isEnded(first), "session ended after disconnect");
    expect(await testLocks.registry.get(ids.project, objectId)).toBeNull();

    const next = await registry.call(
      "test.write",
      { projectId: ids.project, value: "after reconnect" },
      actor(ids.liveToken),
    );
    expect(next.isError).toBeFalsy();
    expect(sessionIdOf(next)).not.toBe(first);
    await sessions.closeAll();
    await link.close();
  });

  it("disconnects within the re-check interval when only the OAuth grant is revoked", async () => {
    const sessions = makeSessions();
    const registry = tools(new ToolRegistry({ sessions }));
    const objectId = randomUUID();
    const oauth = await oauthCredential(["read", "write", "lock"]);
    const result = await registry.call(
      "test.lock",
      { projectId: ids.project, objectId },
      oauth.actor,
    );
    expect(result.isError).toBeFalsy();
    const sessionId = sessionIdOf(result);

    // No access event is published: the periodic re-check alone must notice.
    const revokedAt = Date.now();
    await db
      .update(oauthGrants)
      .set({ revokedAt: new Date() })
      .where(eq(oauthGrants.id, oauth.grantId));
    await waitFor(() => isEnded(sessionId), "session ended after grant revocation");
    expect(Date.now() - revokedAt).toBeLessThan(RECHECK_MS * 4 + 1000);
    expect(await testLocks.registry.get(ids.project, objectId)).toBeNull();
    await sessions.closeAll();
  });

  it("gives a read token under a read+write grant a read-only collab connection", async () => {
    const sessions = makeSessions();
    const oauth = await oauthCredential(["read", "write", "lock"], ["read"]);
    const session = await sessions.forProject(oauth.actor, ids.project);
    const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, session.id));
    expect(row).toMatchObject({ grantId: oauth.grantId, tokenRowId: oauth.tokenRowId });
    // The collab server opened the project read-only: the write is refused, nothing changes.
    await expect(
      session.transact(ids.projectDoc, (doc) => {
        doc.getMap("agent").set("value", "from a read token");
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
    // Refused before applying (the connection was announced read-only): the session goes on.
    expect(session.ended).toBe(false);
    expect((await session.doc(ids.projectDoc)).getMap("agent").get("value")).not.toBe(
      "from a read token",
    );
    await expect(session.lock(randomUUID())).rejects.toMatchObject({ code: "forbidden" });
    await sessions.closeAll();
  });

  it("follows a refreshed token, and stops renewing locks once its token expires", async () => {
    const sessions = makeSessions(60_000, { heartbeatMs: 100 });
    const registry = tools(new ToolRegistry({ sessions }));
    const oauth = await oauthCredential(["read", "write", "lock"]);
    const lock = (who: McpActor, objectId: string) =>
      registry.call("test.lock", { projectId: ids.project, objectId }, who);
    const kept = randomUUID();
    const sessionId = sessionIdOf(await lock(oauth.actor, kept));

    // A refresh: the next call presents a new token of the same grant; the old one expires.
    const refreshed = await accessToken(oauth.grantId, ["read", "write", "lock"]);
    const second = randomUUID();
    const next = await lock({ ...oauth.actor, tokenRowId: refreshed }, second);
    expect(sessionIdOf(next)).toBe(sessionId);
    const [row] = await db.select().from(agentSessions).where(eq(agentSessions.id, sessionId));
    expect(row?.tokenRowId).toBe(refreshed);
    const expire = (id: string) =>
      db
        .update(oauthTokens)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(oauthTokens.id, id));
    await expire(oauth.tokenRowId);
    await new Promise((done) => setTimeout(done, 400));
    expect(await isEnded(sessionId)).toBe(false);
    expect(await testLocks.registry.get(ids.project, kept)).toMatchObject({ actorId: sessionId });

    // Without another refresh, the token it acts with expires: renewal fails and the locks go.
    await expire(refreshed);
    await waitFor(
      async () =>
        (await testLocks.registry.get(ids.project, kept)) === null &&
        (await testLocks.registry.get(ids.project, second)) === null,
      "locks released after the token expired",
    );
    await waitFor(() => isEnded(sessionId), "session ended after the token expired");
    await sessions.closeAll();
  });

  it("loses collab access on re-check when its token expires, with no lock to renew", async () => {
    const sessions = makeSessions();
    const registry = tools(new ToolRegistry({ sessions }));
    const oauth = await oauthCredential(["read", "write"]);
    const result = await registry.call(
      "test.write",
      { projectId: ids.project, value: "before expiry" },
      oauth.actor,
    );
    expect(result.isError).toBeFalsy();
    const sessionId = sessionIdOf(result);
    const own = opened.find((options) => options.sessionId === sessionId);
    if (!own) throw new Error("session not captured");
    await db
      .update(oauthTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(oauthTokens.id, oauth.tokenRowId));
    // The collab server's periodic re-check closes the connection; the session ends with it.
    await waitFor(() => isEnded(sessionId), "session ended after the token expired");
    expect(
      await tryToken(
        agentCollabToken({ sessionId, sessionSecret: own.sessionSecret, agentToken: AGENT_TOKEN }),
      ),
    ).toBe("unauthenticated");
    await sessions.closeAll();
  });

  it("restores under the lease, fences both sessions and reopens the saved source", async () => {
    const sessions = makeSessions(),
      locks = testLocks.registry;
    const projectId = randomUUID(),
      rootId = randomUUID(),
      sourceId = DocId.parse(randomUUID()),
      pageId = newId<"PageId">();
    await db.insert(projects).values({
      id: projectId,
      workspaceId: ids.workspace,
      name: "Restore",
      slug: "restore",
      createdBy: ids.user,
    });
    await db.insert(docs).values([
      { id: rootId, kind: "project", ownerId: projectId, schemaVersion: CURRENT_SCHEMA_VERSION },
      {
        id: sourceId,
        kind: "page",
        ownerId: projectId,
        parentDocId: rootId,
        schemaVersion: CURRENT_SCHEMA_VERSION,
      },
    ]);
    const rootDoc = createProjectDoc(
      {
        settings: {
          breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
          defaultBreakpointId: "desktop",
          visualEditor: { writeTailwind: false },
        },
        libraryPrefix: "site",
      },
      "system",
    );
    addPage(
      projectDoc(rootDoc),
      {
        id: pageId,
        name: "Home",
        sourceDocId: sourceId,
        meta: { tags: [] },
        attachments: [],
        datasets: {},
        kind: "screen",
        deterministic: false,
      },
      "system",
    );
    for (const [docId, doc] of [
      [rootId, rootDoc],
      [sourceId, createPageSourceDoc({ html: "Saved" }, "system")],
    ] as const) {
      await db.insert(docUpdates).values({
        docId,
        update: Buffer.from(Y.encodeStateAsUpdate(doc)),
        actorKind: "user",
        actorId: ids.user,
      });
      doc.destroy();
    }
    const versions = new ProjectVersions(db, async (id) => {
      await persistence.flushDoc(id);
    });
    const saved = await versions.captureProjectVersion(
      projectId,
      "named",
      "Saved",
      undefined,
      ids.user,
    );
    if (!saved) throw new Error("Missing version");
    const auth = createBearerAuthenticate({
      resource: "https://example/mcp",
      clientKey: () => "test",
      verifier: {
        verify: () =>
          Promise.resolve({
            ...actor(ids.liveToken),
            kind: "api_token",
            role: "editor",
            scopes: ["read", "write", "lock"],
          }),
      },
    });
    const caller = await auth({
      headers: { authorization: "Bearer test-only" },
    } as IncomingMessage);
    const first = await sessions.forProject(caller, projectId),
      second = await sessions.forProject(actor(ids.otherToken), projectId);
    const outside = await sessions.forProject(caller, ids.project);
    const outsideId = randomUUID();
    await outside.lock(outsideId);
    await first.lock(sourceId);
    await second.lock(randomUUID());
    await first.transact(sourceId, (doc) => doc.getText("html").insert(0, "Later "), {
      objectId: sourceId,
    });
    expect((await second.doc(sourceId)).getText("html").toJSON()).toBe("Later Saved");
    const prefix = config.REDIS_KEY_PREFIX,
      keys = restoreKeys(prefix),
      instance = randomUUID(),
      subscriber = redis.duplicate();
    const stop = await startRestoreResponder(redis, subscriber, prefix, instance, {
      db,
      locks,
      versions,
      server: server.hocuspocus,
    });
    const job = {
      projectId,
      versionId: saved.id,
      requestId: randomUUID(),
      userId: ids.user,
      actorKind: "agent" as const,
    };
    const registry = new ToolRegistry({ sessions });
    registerPageReads(registry, { db });
    registerVersionWrites(registry, {
      apiUrl: "https://api.test",
      request: async (url, init) => {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-only");
        const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
        if (path.endsWith("/version.restore")) {
          await redis.set(keys.reply(job), "queued", "EX", 30);
          await redis.publish(keys.worker(instance), JSON.stringify(job));
          return Response.json({ requestId: job.requestId });
        }
        const raw = await redis.get(keys.reply(job));
        if (!raw || raw === "pending" || raw === "queued")
          return Response.json({ requestId: job.requestId, status: "pending" });
        const reply = RestoreReply.parse(JSON.parse(raw));
        return Response.json(
          reply.status === "ok"
            ? { requestId: job.requestId, status: "ok", safetyVersionId: reply.safetyId }
            : { ...reply, requestId: job.requestId },
        );
      },
    });
    try {
      await expect(
        restoreVersion(
          { db, locks, versions, server: server.hocuspocus },
          { projectId, versionId: saved.id, userId: ids.user },
        ),
      ).rejects.toMatchObject({ code: "locked" });
      expect(await isEnded(first.id)).toBe(false);
      expect(await isEnded(second.id)).toBe(false);
      expect(await locks.get(projectId, sourceId)).toMatchObject({ actorId: first.id });
      await first.unlock(sourceId);
      const result = await registry.call(
        "version.restore",
        { projectId, versionId: saved.id, requestId: job.requestId, confirm: true },
        caller,
      );
      const { safetyVersionId } = z
        .object({ status: z.literal("ok"), safetyVersionId: z.uuid() })
        .parse(result.structuredContent);
      const safety = await versions.loadProjectVersion(projectId, safetyVersionId);
      const copy = new Y.Doc();
      Y.applyUpdate(copy, safety.sources.get(sourceId)!);
      expect(copy.getText("html").toJSON()).toBe("Later Saved");
      copy.destroy();
      for (const stale of [first, second]) {
        expect(await isEnded(stale.id)).toBe(true);
        await expect(
          stale.transact(rootId, (doc) => doc.getMap("probe").set("stale", true)),
        ).rejects.toMatchObject({ code: "conflict" });
      }
      expect(await locks.listByProject(projectId)).toEqual([]);
      expect(await locks.get(ids.project, outsideId)).toMatchObject({ actorId: outside.id });
      expect(
        (await registry.call("page.get", { projectId, pageId }, caller)).structuredContent,
      ).toMatchObject({ html: "Saved" });
      expect((await sessions.forProject(caller, projectId)).id).not.toBe(first.id);
    } finally {
      await stop();
      subscriber.disconnect();
      await sessions.closeAll();
    }
  });
});
