import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Test } from "@nestjs/testing";
import { createBearerAuthenticate } from "@virta/mcp/auth";
import { createServer, MCP_PATH } from "@virta/mcp/server";
import { ToolRegistry } from "@virta/mcp/tools";
import { registerWorkspaceTools } from "@virta/mcp/workspace";
import { accessOutputs, agentOutputs, MemberDirectory } from "@virta/schema";
import {
  ACCESS_EVENTS_CHANNEL,
  subscribeAccessEvents,
  type AccessChangedEvent,
} from "@virta/schema/access-events";
import { createCredentialVerifier, generateApiToken } from "@virta/schema/api-tokens";
import {
  apiTokens,
  auditLog,
  createDb,
  oauthGrants,
  users,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { findMcpCredential } from "@virta/schema/oauth";
import { and, asc, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig, type Config } from "../config/config";
import type { NestExpressApplication } from "@nestjs/platform-express";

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

type MailpitMessage = { Subject: string; Text: string; HTML: string };
type Workspace = { id: string; name: string; slug: string; role: string; createdAt: string };
type Member = { userId: string; email: string; name: string; role: string };

async function readMail(to: string): Promise<MailpitMessage> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const query = new URLSearchParams({ query: `to:"${to}"` });
    const res = await fetch(`${mailApi}/search?${query.toString()}`);
    const body = (await res.json()) as { messages: { ID: string }[] };
    const newest = body.messages[0];
    if (newest) {
      return (await (await fetch(`${mailApi}/message/${newest.ID}`)).json()) as MailpitMessage;
    }
    await delay(100);
  }
  throw new Error(`No email for ${to}`);
}

describe("workspaces and members", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let config: Config;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`;

  /** Emailed links point at API_URL; the test server listens on an ephemeral port instead. */
  const verifyLink = (link: string) => {
    const url = new URL(link);
    return fetch(`${base}${url.pathname}${url.search}`, { redirect: "manual" });
  };

  const sessionCookie = (res: Response): string => {
    const header = res.headers.getSetCookie().find((c) => c.startsWith("virta_session="));
    if (!header) throw new Error("No session cookie");
    return header.split(";")[0] ?? "";
  };

  /** Real sign-in through the emailed magic link; returns the cookie and the new user id. */
  const signIn = async (address = email(), locale?: string) => {
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip() },
      body: JSON.stringify(locale ? { email: address, locale } : { email: address }),
    });
    expect(res.status).toBe(202);
    const link = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+)/.exec(
      (await readMail(address)).Text,
    )?.[1];
    const verified = await verifyLink(link ?? "");
    const cookie = sessionCookie(verified);
    const profile = (await (await fetch(`${base}/auth/me`, { headers: { cookie } })).json()) as {
      id: string;
    };
    return { cookie, id: profile.id, email: address };
  };

  const call = (cookie: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const createWorkspace = async (cookie: string, name = "Studio", slug?: string) => {
    const res = await call(cookie, "POST", "/workspaces", slug ? { name, slug } : { name });
    expect(res.status).toBe(201);
    return (await res.json()) as Workspace;
  };

  const addMember = async (
    cookie: string,
    workspaceId: string,
    address: string,
    role: string,
  ): Promise<Member> => {
    const res = await call(cookie, "POST", `/workspaces/${workspaceId}/members`, {
      email: address,
      role,
    });
    expect(res.status).toBe(201);
    return (await res.json()) as Member;
  };

  const auditRows = (workspaceId: string, action: string) =>
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, action)))
      .orderBy(asc(auditLog.id));

  /** Access events published from now until the end of the test (the channel is global). */
  const collectAccessEvents = async () => {
    const events: AccessChangedEvent[] = [];
    const subscriber = redis.duplicate();
    const unsubscribe = await subscribeAccessEvents(
      subscriber,
      (event) => events.push(event),
      ACCESS_EVENTS_CHANNEL,
    );
    onTestFinished(async () => {
      await unsubscribe();
      subscriber.disconnect();
    });
    return events;
  };

  const errorCode = async (res: Response) =>
    ((await res.json()) as { error: { code: string } }).error.code;

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();

    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      INVITE_USER_LIMIT: "5",
      INVITE_WORKSPACE_LIMIT: "7",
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
    await app.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("manages projects and access through scoped MCP calls with immediate effects", async () => {
    const owner = await signIn();
    const { id: workspaceId } = await createWorkspace(owner.cookie);
    const grants = ["projects", "guests", "members", "overrides"];
    const issue = async (userId: string, scopes = grants) => {
      const { secret, hash, prefix } = generateApiToken();
      await db
        .insert(apiTokens)
        .values({ userId, workspaceId, hash, prefix, name: "Design", scopes: ["read", ...scopes] });
      return { secret };
    };
    const registry = new ToolRegistry();
    registerWorkspaceTools(registry, { apiUrl: base });
    const resource = "https://mcp.example/mcp";
    const verifier = createCredentialVerifier({
      db,
      redis,
      lookup: (database, secret, now) => findMcpCredential(database, secret, resource, now),
    });
    const server = createServer({
      registry,
      authenticate: createBearerAuthenticate({ resource, verifier }),
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const client = new Client({ name: "test", version: "1.0.0" });
    onTestFinished(async () => {
      await client.close();
      server.close();
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing MCP port");
    const token = await issue(owner.id);
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL("http://127.0.0.1:" + String(address.port) + MCP_PATH),
        { requestInit: { headers: { authorization: "Bearer " + token.secret } } },
      ),
    );
    const tool = async (name: keyof typeof accessOutputs, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      return result.structuredContent;
    };
    const direct = async (secret: string, name: string, args: Record<string, unknown>) =>
      (
        await fetch(base + "/agent-api/" + name, {
          method: "POST",
          headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
          body: JSON.stringify(args),
        })
      ).status;
    const { projectId, slug } = accessOutputs["project.create"].parse(
      await tool("project.create", { name: "First board" }),
    );
    expect(slug).toBe("first-board");
    expect(await tool("project.archive", { projectId, archived: true })).toEqual({
      archived: true,
    });
    const targetId = randomUUID();
    for (const [name, args] of [
      ["project.update", { name: "Second" }],
      ["guest.list", {}],
      ["guest.invite", { email: email() }],
      ["guest.update", { userId: targetId, permission: "view" }],
      ["guest.remove", { userId: targetId }],
      ["override.list", {}],
      ["override.set", { userId: targetId, role: "viewer" }],
      ["override.remove", { userId: targetId }],
    ] as const) {
      expect(await direct(token.secret, name, { projectId, ...args }), name).toBe(403);
    }
    // The scenario makes more admin calls than one minute's budget allows; start a fresh window.
    const budgets = await redis.keys("*agent-api:*");
    if (budgets.length > 0) await redis.del(...budgets);
    expect(await tool("project.archive", { projectId, archived: false })).toEqual({
      archived: false,
    });
    expect(await tool("project.update", { projectId, name: "Second" })).toEqual({
      id: projectId,
      name: "Second",
    });
    expect(await tool("workspace.rename", { name: "Studio B" })).toEqual({
      id: workspaceId,
      name: "Studio B",
    });
    const events = await collectAccessEvents();
    const guestEmail = email();
    const guest = accessOutputs["guest.invite"].parse(
      await tool("guest.invite", { projectId, email: guestEmail, permission: "edit" }),
    );
    expect(guest.invited).toBe(true);
    expect((await readMail(guestEmail)).Text).toContain("Second");
    expect(await tool("guest.list", { projectId })).toMatchObject({
      guests: [{ userId: guest.userId, permission: "edit" }],
    });
    expect(
      await direct((await issue(guest.userId)).secret, "project.update", {
        projectId,
        name: "Denied",
      }),
    ).toBe(401);
    expect(
      await tool("guest.update", { projectId, userId: guest.userId, permission: "view" }),
    ).toMatchObject({ permission: "view" });
    expect(await tool("guest.remove", { projectId, userId: guest.userId })).toEqual({
      removed: true,
    });
    const memberEmail = email();
    const { userId } = accessOutputs["member.add"].parse(
      await tool("member.add", { email: memberEmail, role: "editor" }),
    );
    expect((await readMail(memberEmail)).Text).toContain("Studio B");
    const list = await client.callTool({
      name: "member.list",
      arguments: { includeDirectory: true },
    });
    const directory = agentOutputs["member.list"].parse(list.structuredContent).directory;
    if (!directory) throw new Error("Missing member directory");
    expect(directory.projects).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: projectId })]),
    );
    expect(directory.agents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "token", userId: owner.id, name: "Design" }),
      ]),
    );
    expect(directory.pending).toEqual(
      expect.arrayContaining([expect.objectContaining({ email: memberEmail })]),
    );

    const editor = await issue(userId);
    const deniedEmail = email();
    expect(await direct(editor.secret, "member.add", { email: deniedEmail, role: "admin" })).toBe(
      403,
    );
    expect(
      await direct(editor.secret, "override.set", { projectId, userId: owner.id, role: "viewer" }),
    ).toBe(403);
    expect(await tool("override.set", { projectId, userId, role: "viewer" })).toEqual({
      userId,
      role: "viewer",
    });
    expect(await tool("override.list", { projectId })).toEqual({
      overrides: [{ userId, role: "viewer" }],
    });
    expect(
      await direct(editor.secret, "guest.invite", {
        projectId,
        email: deniedEmail,
        permission: "edit",
      }),
    ).toBe(403);
    expect(await direct(editor.secret, "project.update", { projectId, name: "Denied" })).toBe(403);
    expect(await tool("override.remove", { projectId, userId })).toEqual({ removed: true });
    expect(await direct(editor.secret, "guest.list", { projectId })).toBe(201);
    expect(await tool("member.setRole", { userId, role: "viewer" })).toEqual({
      userId,
      role: "viewer",
    });
    expect(await direct(editor.secret, "project.create", { name: "Denied" })).toBe(403);
    expect(await tool("member.remove", { userId, confirm: true })).toEqual({ removed: true });
    const limited = await issue(owner.id, []);
    for (const [name, args] of [
      ["project.update", { projectId, name: "Denied" }],
      ["guest.invite", { projectId, email: deniedEmail, permission: "edit" }],
      ["override.list", { projectId }],
      ["member.add", { email: deniedEmail, role: "editor" }],
    ] as const)
      expect(await direct(limited.secret, name, args)).toBe(403);
    const adminToken = await issue(owner.id);
    expect(
      await direct(adminToken.secret, "member.add", {
        email: owner.email.toUpperCase(),
        role: "editor",
      }),
    ).toBe(403);
    expect(
      await direct(adminToken.secret, "guest.invite", {
        projectId,
        email: owner.email,
        permission: "view",
      }),
    ).toBe(403);
    expect(
      await direct(adminToken.secret, "override.set", {
        projectId,
        userId: owner.id,
        role: "viewer",
      }),
    ).toBe(403);
    expect(
      await direct(adminToken.secret, "member.remove", { userId: owner.id, confirm: true }),
    ).toBe(403);
    expect(
      await direct(adminToken.secret, "member.setRole", { userId: owner.id, role: "editor" }),
    ).toBe(403);
    const other = await createWorkspace(owner.cookie, "Another");
    const foreign = await call(owner.cookie, "POST", "/workspaces/" + other.id + "/projects", {
      name: "Foreign",
    });
    const { id } = (await foreign.json()) as { id: string };
    expect(
      await direct(adminToken.secret, "project.archive", { projectId: id, archived: true }),
    ).toBe(403);
    expect(await db.select().from(users).where(eq(users.email, deniedEmail))).toEqual([]);
    const query = new URLSearchParams({ query: 'to:"' + deniedEmail + '"' });
    expect(await (await fetch(mailApi + "/search?" + query.toString())).json()).toMatchObject({
      messages: [],
    });
    expect(events).toContainEqual({ projectId, userId });
    expect(events).toContainEqual({ projectId, userId: guest.userId });
    expect(events).toContainEqual({ workspaceId, userId });
    for (const action of [
      "project.create",
      "project.rename",
      "project.archive",
      "project.unarchive",
      "permission.guest_invite",
      "permission.guest_change",
      "permission.guest_revoke",
      "permission.project_override_set",
      "permission.project_override_clear",
      "workspace.update",
      "member.invite",
      "member.role_change",
      "member.remove",
    ]) {
      expect(await auditRows(workspaceId, action)).toMatchObject([
        { actorKind: "agent", actorId: owner.id },
      ]);
    }
  });

  describe("workspaces", () => {
    it("requires authentication", async () => {
      expect((await call(undefined, "POST", "/workspaces", { name: "X" })).status).toBe(401);
      expect((await call(undefined, "GET", "/workspaces")).status).toBe(401);
    });

    it("creates a workspace with the creator as admin and a slug from the name", async () => {
      const owner = await signIn();
      const created = await createWorkspace(owner.cookie, "Café del Mar");
      expect(created).toMatchObject({ name: "Café del Mar", slug: "cafe-del-mar", role: "admin" });
      expect(Object.keys(created).sort()).toEqual(["createdAt", "id", "name", "role", "slug"]);

      const [membership] = await db
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, created.id));
      expect(membership).toMatchObject({ userId: owner.id, role: "admin" });

      const [row] = await auditRows(created.id, "workspace.create");
      expect(row).toMatchObject({ actorId: owner.id, actorKind: "user", target: created.id });
      expect(row?.meta).toMatchObject({ name: "Café del Mar", slug: "cafe-del-mar" });
    });

    it("resolves slug collisions with a suffix and honours explicit slugs", async () => {
      const owner = await signIn();
      const name = `Collide ${randomUUID().slice(0, 8)}`;
      const first = await createWorkspace(owner.cookie, name);
      const second = await createWorkspace(owner.cookie, name);
      expect(second.slug).not.toBe(first.slug);
      expect(second.slug.startsWith(`${first.slug}-`)).toBe(true);

      const explicit = `explicit-${randomUUID().slice(0, 8)}`;
      expect((await createWorkspace(owner.cookie, "A", explicit)).slug).toBe(explicit);
      const taken = await call(owner.cookie, "POST", "/workspaces", { name: "B", slug: explicit });
      expect(taken.status).toBe(409);
      expect(await errorCode(taken)).toBe("conflict");
    });

    it("validates input", async () => {
      const owner = await signIn();
      for (const body of [
        {},
        { name: "  " },
        { name: "x".repeat(81) },
        { name: "A", slug: "Bad Slug" },
        { name: "A", extra: 1 },
      ]) {
        const res = await call(owner.cookie, "POST", "/workspaces", body);
        expect(res.status).toBe(400);
        expect(await errorCode(res)).toBe("validation");
      }
    });

    it("lists only the workspaces the user belongs to, with their role", async () => {
      const owner = await signIn();
      const other = await signIn();
      const mine = await createWorkspace(owner.cookie, "Mine");
      await createWorkspace(other.cookie, "Theirs");
      const shared = await createWorkspace(other.cookie, "Shared");
      await addMember(other.cookie, shared.id, owner.email, "viewer");

      const res = await call(owner.cookie, "GET", "/workspaces");
      expect(res.status).toBe(200);
      const list = (await res.json()) as Workspace[];
      expect(list.map((w) => [w.name, w.role])).toEqual([
        ["Mine", "admin"],
        ["Shared", "viewer"],
      ]);
      expect(list[0]?.id).toBe(mine.id);
    });

    it("renames as admin, audits it, and forbids editors, viewers and strangers", async () => {
      const owner = await signIn();
      const editor = await signIn();
      const viewer = await signIn();
      const stranger = await signIn();
      const ws = await createWorkspace(owner.cookie, "Old");
      await addMember(owner.cookie, ws.id, editor.email, "editor");
      await addMember(owner.cookie, ws.id, viewer.email, "viewer");

      const res = await call(owner.cookie, "PATCH", `/workspaces/${ws.id}`, { name: "New" });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: ws.id, name: "New", slug: ws.slug });
      const [row] = await auditRows(ws.id, "workspace.update");
      expect(row).toMatchObject({ actorId: owner.id, target: ws.id });
      expect(row?.meta).toEqual({ from: { name: "Old" }, to: { name: "New" } });

      for (const who of [editor, viewer, stranger]) {
        const denied = await call(who.cookie, "PATCH", `/workspaces/${ws.id}`, { name: "Hax" });
        expect(denied.status).toBe(403);
        expect(await errorCode(denied)).toBe("forbidden");
      }
      expect(
        (await call(owner.cookie, "PATCH", `/workspaces/${randomUUID()}`, { name: "Z" })).status,
      ).toBe(403);
      expect(
        (await call(owner.cookie, "PATCH", "/workspaces/not-a-uuid", { name: "Z" })).status,
      ).toBe(400);
    });
  });

  describe("import origins", () => {
    it("lets members read the allowlist and only admins write it", async () => {
      const owner = await signIn();
      const editor = await signIn();
      const viewer = await signIn();
      const stranger = await signIn();
      const ws = await createWorkspace(owner.cookie, "Imports");
      await addMember(owner.cookie, ws.id, editor.email, "editor");
      await addMember(owner.cookie, ws.id, viewer.email, "viewer");
      const path = `/workspaces/${ws.id}/import-origins`;

      for (const who of [owner, editor, viewer]) {
        const res = await call(who.cookie, "GET", path);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ origins: [] });
      }
      const origins = [
        { origin: "https://fonts.example.com", allowConnect: false },
        { origin: "https://api.example.com", allowConnect: true },
      ];
      // An editor cannot widen what every frame of the workspace may reach.
      for (const who of [editor, viewer, stranger]) {
        const denied = await call(who.cookie, "PUT", path, { origins });
        expect(denied.status).toBe(403);
        expect(await errorCode(denied)).toBe("forbidden");
      }
      expect((await call(stranger.cookie, "GET", path)).status).toBe(403);
      for (const bad of [
        [{ origin: "https://a.com; script-src *", allowConnect: false }],
        [{ origin: "http://plain.example.com", allowConnect: false }],
        [{ origin: "https://*.example.com", allowConnect: false }],
        [origins[0], origins[0]],
      ]) {
        const res = await call(owner.cookie, "PUT", path, { origins: bad });
        expect(res.status).toBe(400);
        expect(await errorCode(res)).toBe("validation");
      }

      const saved = await call(owner.cookie, "PUT", path, { origins });
      expect(saved.status).toBe(200);
      const sorted = [origins[1], origins[0]];
      expect(await saved.json()).toEqual({ origins: sorted });
      expect(await (await call(editor.cookie, "GET", path)).json()).toEqual({ origins: sorted });
      const [row] = await auditRows(ws.id, "workspace.update");
      expect(row).toMatchObject({ actorId: owner.id, target: ws.id });
      expect(row?.meta).toEqual({ from: { importOrigins: [] }, to: { importOrigins: sorted } });
      // The workspace itself is unchanged.
      const [listed] = (await (
        await call(owner.cookie, "GET", "/workspaces")
      ).json()) as Workspace[];
      expect(listed).toMatchObject({ id: ws.id, name: "Imports", slug: ws.slug });
    });
  });

  describe("members", () => {
    const directory = async (cookie: string, id: string) =>
      MemberDirectory.parse(
        await (await call(cookie, "GET", `/workspaces/${id}/members/directory`)).json(),
      );
    it("restricts resends and revocations and invalidates old links across reinvites", async () => {
      const owner = await signIn(),
        viewer = await signIn(),
        stranger = await signIn();
      const ws = await createWorkspace(owner.cookie);
      const base = `/workspaces/${ws.id}/members`;
      const member = await addMember(owner.cookie, ws.id, viewer.email, "viewer");
      expect((await call(stranger.cookie, "GET", base + "/directory")).status).toBe(403);
      const grant = {
        workspaceId: ws.id,
        userId: viewer.id,
        clientId: "app",
        clientName: "Assistant",
        scopes: ["read", "write", "comment"],
        resource: "https://mcp.example/mcp",
      };
      await db
        .insert(oauthGrants)
        .values([grant, { ...grant, clientId: "old", revokedAt: new Date() }]);
      const data = await directory(owner.cookie, ws.id);
      expect(data.agents).toEqual([
        {
          name: grant.clientName,
          kind: "oauth",
          userId: viewer.id,
          scopes: ["read", "comment"],
          lastUsedAt: null,
        },
      ]);
      expect(data.activity).toEqual(
        expect.arrayContaining([expect.objectContaining({ userId: owner.id })]),
      );
      expect(data.pending).toMatchObject([
        { email: viewer.email, role: "viewer", userId: member.userId },
      ]);
      const path = base + "/" + member.userId + "/invites/" + data.pending[0]?.id;
      expect((await call(viewer.cookie, "POST", path + "/resend")).status).toBe(403);
      expect((await call(viewer.cookie, "DELETE", path)).status).toBe(403);
      expect((await call(owner.cookie, "POST", path + "/resend")).status).toBe(204);
      const link = /https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+/.exec(
        (await readMail(viewer.email)).Text,
      )?.[0];
      expect((await call(owner.cookie, "DELETE", path)).status).toBe(204);
      expect((await directory(owner.cookie, ws.id)).pending).toEqual([]);
      expect((await call(viewer.cookie, "GET", base)).status).toBe(403);
      await addMember(owner.cookie, ws.id, viewer.email, "editor");
      const revoked = await verifyLink(link ?? "");
      expect(revoked.status).toBe(303);
      expect(revoked.headers.get("location")).toBe(
        new URL("/login?authError=magic_link_invalid", config.WEB_URL).toString(),
      );
      expect(revoked.headers.has("set-cookie")).toBe(false);
      expect((await call(owner.cookie, "DELETE", path)).status).toBe(404);
      expect((await directory(owner.cookie, ws.id)).pending).toMatchObject([{ role: "editor" }]);
    });

    it("lists members for any member and forbids non-members", async () => {
      const owner = await signIn();
      const viewer = await signIn();
      const stranger = await signIn();
      const ws = await createWorkspace(owner.cookie);
      await addMember(owner.cookie, ws.id, viewer.email, "viewer");

      for (const who of [owner, viewer]) {
        const res = await call(who.cookie, "GET", `/workspaces/${ws.id}/members`);
        expect(res.status).toBe(200);
        const list = (await res.json()) as Member[];
        expect(list.map((m) => m.role).sort()).toEqual(["admin", "viewer"]);
        expect(Object.keys(list[0] ?? {}).sort()).toEqual([
          "avatarAssetId",
          "email",
          "name",
          "role",
          "userId",
        ]);
      }
      const denied = await call(stranger.cookie, "GET", `/workspaces/${ws.id}/members`);
      expect(denied.status).toBe(403);
    });

    it("adds an existing user and sends an invitation email in their locale", async () => {
      const owner = await signIn(email(), "en");
      const invitee = await signIn(email(), "it");
      const ws = await createWorkspace(owner.cookie, "Studio");

      const member = await addMember(owner.cookie, ws.id, invitee.email.toUpperCase(), "editor");
      expect(member).toMatchObject({ userId: invitee.id, email: invitee.email, role: "editor" });

      const mail = await readMail(invitee.email);
      expect(mail.Subject).toContain("Studio");
      expect(mail.Subject).toContain("ti ha invitato");
      const [row] = await auditRows(ws.id, "member.invite");
      expect(row).toMatchObject({ actorId: owner.id, target: invitee.id });
      expect(row?.meta).toMatchObject({ role: "editor", pendingUser: false });
    });

    it("creates a pending user, and the emailed link signs the invitee in", async () => {
      const owner = await signIn(email(), "en");
      const ws = await createWorkspace(owner.cookie, "Studio");
      const address = email();

      const member = await addMember(owner.cookie, ws.id, address, "viewer");
      expect(member.email).toBe(address);
      const [pending] = await db.select().from(users).where(eq(users.email, address));
      expect(pending?.id).toBe(member.userId);
      const [invite] = (await directory(owner.cookie, ws.id)).pending;
      expect(invite?.email).toBe(address);

      const mail = await readMail(address);
      expect(mail.Subject).toMatch(/invited you to Studio on Virta/);
      expect(mail.HTML).toContain("Studio");
      const link = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+)/.exec(mail.Text)?.[1];
      const verified = await verifyLink(link ?? "");
      expect(verified.status).toBe(303);
      const cookie = sessionCookie(verified);
      const listed = await call(cookie, "GET", "/workspaces");
      expect(((await listed.json()) as Workspace[]).map((w) => [w.id, w.role])).toEqual([
        [ws.id, "viewer"],
      ]);
      const [row] = await auditRows(ws.id, "member.invite");
      expect(row?.meta).toMatchObject({ pendingUser: true });
      expect((await directory(owner.cookie, ws.id)).pending).toEqual([]);
      expect(
        (
          await call(
            owner.cookie,
            "DELETE",
            `/workspaces/${ws.id}/members/${member.userId}/invites/${invite?.id}`,
          )
        ).status,
      ).toBe(404);
    });

    it("rejects duplicates, bad bodies, and non-admins adding members", async () => {
      const owner = await signIn();
      const editor = await signIn();
      const ws = await createWorkspace(owner.cookie);
      await addMember(owner.cookie, ws.id, editor.email, "editor");

      const dup = await call(owner.cookie, "POST", `/workspaces/${ws.id}/members`, {
        email: editor.email,
        role: "viewer",
      });
      expect(dup.status).toBe(409);
      for (const body of [
        { email: "nope", role: "viewer" },
        { email: email(), role: "owner" },
        { role: "viewer" },
      ]) {
        expect(
          (await call(owner.cookie, "POST", `/workspaces/${ws.id}/members`, body)).status,
        ).toBe(400);
      }
      const denied = await call(editor.cookie, "POST", `/workspaces/${ws.id}/members`, {
        email: email(),
        role: "viewer",
      });
      expect(denied.status).toBe(403);
    });

    it("rate limits invitations per user without side effects, and per workspace", async () => {
      const owner = await signIn();
      const second = await signIn();
      const ws = await createWorkspace(owner.cookie);
      await addMember(owner.cookie, ws.id, second.email, "admin");
      for (let i = 0; i < config.INVITE_USER_LIMIT - 1; i++) {
        await addMember(owner.cookie, ws.id, email(), "viewer");
      }

      const blocked = email();
      const res = await call(owner.cookie, "POST", `/workspaces/${ws.id}/members`, {
        email: blocked,
        role: "viewer",
      });
      expect(res.status).toBe(429);
      expect(await errorCode(res)).toBe("rate_limited");
      expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await db.select().from(users).where(eq(users.email, blocked))).toHaveLength(0);
      expect(await auditRows(ws.id, "member.invite")).toHaveLength(config.INVITE_USER_LIMIT);
      const members = await call(owner.cookie, "GET", `/workspaces/${ws.id}/members`);
      expect(((await members.json()) as Member[]).map((m) => m.email)).not.toContain(blocked);
      const mails = await fetch(
        `${mailApi}/search?${new URLSearchParams({ query: `to:"${blocked}"` }).toString()}`,
      );
      expect(((await mails.json()) as { messages: unknown[] }).messages).toHaveLength(0);

      // The workspace budget (7) is shared: the second admin is under their own limit.
      for (let i = 0; i < config.INVITE_WORKSPACE_LIMIT - config.INVITE_USER_LIMIT; i++) {
        await addMember(second.cookie, ws.id, email(), "viewer");
      }
      const full = await call(second.cookie, "POST", `/workspaces/${ws.id}/members`, {
        email: email(),
        role: "viewer",
      });
      expect(full.status).toBe(429);
    });

    it("changes a role as admin and audits it; no-op changes are not audited", async () => {
      const owner = await signIn();
      const target = await signIn();
      const ws = await createWorkspace(owner.cookie);
      await addMember(owner.cookie, ws.id, target.email, "viewer");

      const res = await call(owner.cookie, "PATCH", `/workspaces/${ws.id}/members/${target.id}`, {
        role: "editor",
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ userId: target.id, role: "editor" });
      await call(owner.cookie, "PATCH", `/workspaces/${ws.id}/members/${target.id}`, {
        role: "editor",
      });

      const rows = await auditRows(ws.id, "member.role_change");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorId: owner.id, target: target.id });
      expect(rows[0]?.meta).toEqual({ from: "viewer", to: "editor" });

      const missing = await call(
        owner.cookie,
        "PATCH",
        `/workspaces/${ws.id}/members/${randomUUID()}`,
        { role: "viewer" },
      );
      expect(missing.status).toBe(404);
    });

    it("forbids an editor from changing roles, including their own", async () => {
      const owner = await signIn();
      const editor = await signIn();
      const viewer = await signIn();
      const ws = await createWorkspace(owner.cookie);
      await addMember(owner.cookie, ws.id, editor.email, "editor");
      await addMember(owner.cookie, ws.id, viewer.email, "viewer");

      for (const [target, role] of [
        [viewer.id, "admin"],
        [editor.id, "admin"],
        [owner.id, "viewer"],
      ] as const) {
        const res = await call(editor.cookie, "PATCH", `/workspaces/${ws.id}/members/${target}`, {
          role,
        });
        expect(res.status).toBe(403);
        expect(await errorCode(res)).toBe("forbidden");
      }
      expect(await auditRows(ws.id, "member.role_change")).toHaveLength(0);
    });

    it("returns conflict when demoting or removing the last admin", async () => {
      const owner = await signIn();
      const ws = await createWorkspace(owner.cookie);
      const demote = await call(owner.cookie, "PATCH", `/workspaces/${ws.id}/members/${owner.id}`, {
        role: "editor",
      });
      expect(demote.status).toBe(409);
      expect(await errorCode(demote)).toBe("conflict");
      const remove = await call(owner.cookie, "DELETE", `/workspaces/${ws.id}/members/${owner.id}`);
      expect(remove.status).toBe(409);
      expect(await errorCode(remove)).toBe("conflict");

      const second = await signIn();
      await addMember(owner.cookie, ws.id, second.email, "admin");
      expect(
        (
          await call(owner.cookie, "PATCH", `/workspaces/${ws.id}/members/${owner.id}`, {
            role: "viewer",
          })
        ).status,
      ).toBe(200);
      const again = await call(
        second.cookie,
        "DELETE",
        `/workspaces/${ws.id}/members/${second.id}`,
      );
      expect(again.status).toBe(409);
    });

    it("never lets two admins demote each other concurrently", async () => {
      const a = await signIn();
      const b = await signIn();
      const ws = await createWorkspace(a.cookie);
      await addMember(a.cookie, ws.id, b.email, "admin");

      const results = await Promise.all([
        call(a.cookie, "PATCH", `/workspaces/${ws.id}/members/${b.id}`, { role: "viewer" }),
        call(b.cookie, "PATCH", `/workspaces/${ws.id}/members/${a.id}`, { role: "viewer" }),
      ]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses[0]).toBe(200);
      expect([403, 409]).toContain(statuses[1]);
      const admins = await db
        .select()
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, ws.id), eq(workspaceMembers.role, "admin")));
      expect(admins).toHaveLength(1);
    });

    it("removes a member as admin and audits it; others are forbidden", async () => {
      const owner = await signIn();
      const editor = await signIn();
      const target = await signIn();
      const ws = await createWorkspace(owner.cookie);
      await addMember(owner.cookie, ws.id, editor.email, "editor");
      await addMember(owner.cookie, ws.id, target.email, "viewer");

      const denied = await call(
        editor.cookie,
        "DELETE",
        `/workspaces/${ws.id}/members/${target.id}`,
      );
      expect(denied.status).toBe(403);

      const res = await call(owner.cookie, "DELETE", `/workspaces/${ws.id}/members/${target.id}`);
      expect(res.status).toBe(204);
      const [row] = await auditRows(ws.id, "member.remove");
      expect(row).toMatchObject({ actorId: owner.id, target: target.id });
      expect(row?.meta).toEqual({ role: "viewer", left: false });
      expect((await call(target.cookie, "GET", `/workspaces/${ws.id}/members`)).status).toBe(403);
      expect(
        (await call(owner.cookie, "DELETE", `/workspaces/${ws.id}/members/${target.id}`)).status,
      ).toBe(404);
    });

    it("lets a non-admin member leave the workspace", async () => {
      const owner = await signIn();
      const editor = await signIn();
      const ws = await createWorkspace(owner.cookie);
      await addMember(owner.cookie, ws.id, editor.email, "editor");

      const res = await call(editor.cookie, "DELETE", `/workspaces/${ws.id}/members/${editor.id}`);
      expect(res.status).toBe(204);
      const [row] = await auditRows(ws.id, "member.remove");
      expect(row?.meta).toEqual({ role: "editor", left: true });
    });

    it("tells live collab connections to re-authorize after member changes and logout", async () => {
      const owner = await signIn();
      const target = await signIn();
      const ws = await createWorkspace(owner.cookie);
      const events = await collectAccessEvents();
      const mine = () => events.filter((e) => e.userId === target.id);

      await addMember(owner.cookie, ws.id, target.email, "editor");
      await waitForEvents(mine, 1);
      await call(owner.cookie, "PATCH", `/workspaces/${ws.id}/members/${target.id}`, {
        role: "viewer",
      });
      await waitForEvents(mine, 2);
      await call(owner.cookie, "DELETE", `/workspaces/${ws.id}/members/${target.id}`);
      await waitForEvents(mine, 3);
      expect(mine()).toEqual([
        { workspaceId: ws.id, userId: target.id },
        { workspaceId: ws.id, userId: target.id },
        { workspaceId: ws.id, userId: target.id },
      ]);

      expect((await call(target.cookie, "POST", "/auth/logout")).status).toBe(204);
      await waitForEvents(mine, 4);
      expect(mine()[3]).toEqual({ userId: target.id });
    });
  });
});

async function waitForEvents(read: () => unknown[], count: number): Promise<void> {
  for (let attempt = 0; attempt < 100 && read().length < count; attempt++) await delay(20);
  expect(read()).toHaveLength(count);
}
