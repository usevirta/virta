import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Test } from "@nestjs/testing";
import { createBearerAuthenticate } from "@virta/mcp/auth";
import { registerCommentWrites } from "@virta/mcp/comments";
import { ToolRegistry, type ToolRegistryOptions } from "@virta/mcp/tools";
import { registerWorkspaceTools } from "@virta/mcp/workspace";
import { addNode, BoardId, Node, projectDoc } from "@virta/schema";
import { generateAgentSessionSecret } from "@virta/schema/agent-sessions";
import { generateApiToken } from "@virta/schema/api-tokens";
import {
  agentSessions,
  apiTokens,
  projectVersions,
  applyStoredDoc,
  auditLog,
  createDb,
  commentMail,
  docCheckpoints,
  loadDocState,
  migrateDb,
  projectGuests,
  shareLinks,
  shareKey,
  users,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { deliverCommentMail, type OutgoingMail } from "@virta/schema/mail";
import { findMcpCredential } from "@virta/schema/oauth";
import { parseProjectEventEnvelope, PROJECT_EVENTS_CHANNEL } from "@virta/schema/project-events";
import { hashToken } from "@virta/schema/session";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { AppModule } from "../app.module";
import { SessionService } from "../auth/session.service";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import { NotificationsService } from "../notifications/notifications.service";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { ShareLinksService } from "../share-links/share-links.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { IncomingMessage } from "node:http";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const name = `virta_test_${randomUUID().replaceAll("-", "")}`;
const url = new URL(adminUrl);
url.pathname = "/" + name;
const webUrl = "http://localhost:5180";
const frameId = "frame0000001",
  pageId = "page00000001";

describe("project comment threads", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let db: Db,
    app: NestExpressApplication,
    base: string,
    projectId: string,
    boardId: string,
    path: string;
  let subscriber: Redis;
  const events: string[] = [];
  async function account() {
    const id = randomUUID(),
      email = id + "@example.com";
    await db.insert(users).values({ id, email, name: "Reader", locale: "it" });
    return { id, email, cookie: "virta_session=" + (await app.get(SessionService).create(id)) };
  }
  let owner: Awaited<ReturnType<typeof account>>,
    reader: typeof owner,
    guest: typeof owner,
    outsider: typeof owner;
  function call(user: typeof owner, method: string, route: string, body?: unknown) {
    return fetch(base + route, {
      method,
      headers: { cookie: user.cookie, origin: webUrl, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  const body = { nodes: [{ type: "text", text: "A comment" }] };
  beforeAll(async () => {
    await admin.unsafe(`create database "${name}"`);
    db = createDb(url.href);
    await migrateDb(db);
    const config = loadConfig({
      ...process.env,
      DATABASE_URL: url.href,
      WEB_URL: webUrl,
      SESSION_COOKIE_SECURE: "false",
      REDIS_KEY_PREFIX: name,
    });
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CONFIG)
      .useValue(config)
      .compile();
    app = mod.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttp(app, config);
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
    [owner, reader, guest, outsider] = await Promise.all([
      account(),
      account(),
      account(),
      account(),
    ]);
    const ws = await app.get(WorkspacesService).create(owner.id, { name: "Comment tests" });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: ws.id, userId: reader.id, role: "viewer" });
    const project = await app.get(ProjectsService).create(ws.id, owner.id, { name: "Review" });
    projectId = project.id;
    path = `/projects/${projectId}/threads`;
    await db
      .insert(projectGuests)
      .values({ userId: guest.id, projectId, invitedBy: owner.id, permission: "view" });
    const doc = new Y.Doc();
    const state = await loadDocState(db, project.rootDocId);
    if (!state) throw new Error("Missing root");
    applyStoredDoc(doc, state);
    const boards = projectDoc(doc).boards.toJSON();
    boardId = BoardId.parse(Object.keys(boards)[0]);
    addNode(
      projectDoc(doc),
      BoardId.parse(boardId),
      Node.parse({
        id: frameId,
        type: "frame",
        pageId,
        snapshotId: null,
        viewport: { width: 100, height: "auto" },
        clip: true,
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        rotation: 0,
        locked: false,
      }),
      "system",
    );
    await db
      .insert(docCheckpoints)
      .values({ docId: project.rootDocId, state: Y.encodeStateAsUpdate(doc), uptoUpdateId: 0n });
    doc.destroy();
    subscriber = new Redis(config.REDIS_URL);
    subscriber.on("message", (_channel, raw: string) => {
      const envelope = parseProjectEventEnvelope(raw);
      if (envelope?.projectId === projectId && envelope.event.type === "thread")
        events.push(envelope.event.action);
    });
    await subscriber.subscribe(PROJECT_EVENTS_CHANNEL);
  });
  afterAll(async () => {
    subscriber?.disconnect();
    await app?.close();
    await db?.$client.end();
    await admin.unsafe(`drop database if exists "${name}" with (force)`);
    await admin.end();
  });
  it("limits mention suggestions to names and ids with project access", async () => {
    const route = path + "/people";
    const people = await (await call(owner, "GET", route)).json();
    expect(people).toHaveLength(3);
    expect(people).toEqual(
      expect.arrayContaining([owner, reader, guest].map(({ id }) => ({ id, name: "Reader" }))),
    );
    expect((await call(guest, "GET", route)).status).toBe(403);
    expect((await call(outsider, "GET", route)).status).toBe(403);
  });
  it("creates, filters, reads, replies, reacts, edits, resolves and soft deletes", async () => {
    const anchor = {
      kind: "element",
      boardId,
      frameId,
      vid: "aaaaaaaa",
      rx: 0.1,
      ry: 0.2,
      fallback: { x: 4, y: 5 },
    };
    const create = await call(owner, "POST", path, {
      anchor,
      body: { nodes: [{ type: "mention", userId: reader.id }] },
    });
    expect(create.status).toBe(201);
    expect(await (await call(reader, "GET", path)).json()).toMatchObject([
      {
        creatorName: "Reader",
        authorKind: "user",
        count: 1,
        unread: true,
        mentioned: true,
        participated: false,
        latest: { body: { nodes: [{ type: "mention", userId: reader.id }] } },
      },
    ]);
    const thread = (await create.json()) as { id: string; comment: { id: string } };
    const route = path + "/" + thread.id,
      comment = route + "/comments/" + thread.comment.id;
    const list = async (user: typeof owner, query: string) => {
      const response = await call(user, "GET", path + "?" + query);
      expect(response.status).toBe(200);
      return ((await response.json()) as { id: string }[]).map((row) => row.id);
    };
    for (const query of [
      `boardId=${boardId}`,
      `frameId=${frameId}`,
      `pageId=${pageId}`,
      "status=open",
      "mentions=true",
      "unread=true",
    ])
      expect(await list(reader, query)).toContain(thread.id);
    for (const query of [
      "boardId=board9999999",
      "frameId=frame9999999",
      "pageId=page99999999",
      "status=resolved",
      "mine=true",
    ])
      expect(await list(reader, query)).not.toContain(thread.id);
    expect(await list(owner, "mine=true")).toContain(thread.id);
    expect((await call(reader, "PUT", route + "/read")).status).toBe(204);
    expect(await list(reader, "unread=true")).not.toContain(thread.id);
    expect((await call(reader, "POST", route + "/comments", { body })).status).toBe(201);
    expect(await (await call(reader, "GET", path)).json()).toMatchObject([
      { participated: true, latest: { body } },
    ]);
    const emoji = comment + "/reactions/" + encodeURIComponent("👍");
    expect((await call(reader, "PUT", emoji)).status).toBe(204);
    const get = async () =>
      (await (await call(guest, "GET", route)).json()) as {
        comments: { id: string; body: unknown; deletedAt: string | null; reactions: unknown[] }[];
      };
    expect((await get()).comments.find((c) => c.id === thread.comment.id)?.reactions).toHaveLength(
      1,
    );
    expect((await call(reader, "DELETE", emoji)).status).toBe(204);
    expect((await get()).comments.find((c) => c.id === thread.comment.id)?.reactions).toEqual([]);
    expect((await call(reader, "PATCH", comment, { body })).status).toBe(403);
    expect((await call(reader, "DELETE", comment)).status).toBe(403);
    expect((await call(owner, "PATCH", comment, { body })).status).toBe(204);
    expect(await list(reader, "mentions=true")).not.toContain(thread.id);
    for (const status of ["resolved", "open"]) {
      expect((await call(reader, "PATCH", route, { status })).status).toBe(200);
      expect(await list(reader, "status=" + status)).toContain(thread.id);
    }
    expect((await call(owner, "DELETE", comment)).status).toBe(204);
    const deleted = (await get()).comments.find((c) => c.id === thread.comment.id);
    expect(deleted?.body).toBeNull();
    expect(typeof deleted?.deletedAt).toBe("string");
    expect((await call(owner, "PUT", emoji)).status).toBe(404);
    await expect
      .poll(() => events)
      .toEqual(expect.arrayContaining(["created", "replied", "resolved", "reopened"]));
  });
  it("delivers an Italian mention immediately and a reply once to a participant", async () => {
    const anchor = { kind: "board", boardId, x: 1, y: 2 };
    const res = await call(owner, "POST", path, {
      anchor,
      body: {
        nodes: [
          { type: "mention", userId: reader.id },
          { type: "mention", userId: reader.id },
        ],
      },
    });
    expect(res.status).toBe(201);
    const thread = (await res.json()) as { id: string };
    const inbox = async (user: typeof owner) =>
      (
        (await (await call(user, "GET", "/notifications")).json()) as {
          items: { kind: string; payload: { threadId: string } }[];
        }
      ).items.filter((item) => item.payload.threadId === thread.id);
    expect((await inbox(reader)).map((item) => item.kind)).toEqual(["comment.mention"]);
    expect(await inbox(owner)).toEqual([]);
    expect(
      (await call(reader, "POST", path + "/" + thread.id + "/comments", { body })).status,
    ).toBe(201);
    expect((await inbox(owner)).map((item) => item.kind)).toEqual(["comment.reply"]);
    for (const [to, subject] of [
      [reader.email, "Hai 1 nuova menzione in Review"],
      [owner.email, "Nuova risposta in Review"],
    ] as const) {
      const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;
      const query = new URLSearchParams({ query: `to:"${to}" subject:"${subject}"` });
      await expect
        .poll(async () => {
          const result = (await (await fetch(mailApi + "/search?" + query.toString())).json()) as {
            messages: { ID: string }[];
          };
          for (const mail of result.messages) {
            const message = (await (await fetch(mailApi + "/message/" + mail.ID)).json()) as {
              Text: string;
            };
            if (message.Text.includes(thread.id)) return true;
          }
          return false;
        })
        .toBe(true);
    }
  });
  it("reschedules pending activity, groups unread comments once and drops disabled digests", async () => {
    const settings = "/me/notification-settings";
    const patch = async (digest: string) => call(guest, "PATCH", settings, { digest, hour: 9 });
    expect((await patch("weekly")).status).toBe(400);
    expect((await patch("off")).status).toBe(200);
    const create = async () =>
      (await (
        await call(owner, "POST", path, { body, anchor: { kind: "board", boardId, x: 0, y: 0 } })
      ).json()) as { id: string };
    const pending = () =>
      db
        .select()
        .from(commentMail)
        .where(and(eq(commentMail.userId, guest.id), eq(commentMail.kind, "digest")));
    await create();
    expect(await pending()).toEqual([]);
    expect((await patch("hourly")).status).toBe(200);
    const seen = await create(),
      unread = await create();
    await call(owner, "POST", path + "/" + unread.id + "/comments", { body });
    expect((await pending()).length).toBe(3);
    expect((await patch("daily")).status).toBe(200);
    expect((await pending()).every((row) => row.dueAt.getUTCHours() === 9)).toBe(true);
    expect(await (await call(guest, "GET", settings)).json()).toMatchObject({
      digest: "daily",
      hour: 9,
    });
    await call(guest, "PUT", path + "/" + seen.id + "/read");
    const mails: OutgoingMail[] = [];
    const deliver = () =>
      deliverCommentMail(db, guest.id, webUrl, (mail) => {
        mails.push(mail);
        return Promise.resolve();
      });
    await deliver();
    expect(mails).toEqual([]);
    await db
      .update(commentMail)
      .set({ dueAt: new Date(0) })
      .where(eq(commentMail.userId, guest.id));
    await expect(
      deliverCommentMail(db, guest.id, webUrl, () => Promise.reject(new Error("SMTP unavailable"))),
    ).rejects.toThrow("SMTP unavailable");
    expect(await pending()).toHaveLength(3);
    await deliver();
    await deliver();
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain("2 da leggere");
    expect(mails[0]?.text).toContain(unread.id);
    expect(mails[0]?.text).not.toContain(seen.id);
  });
  it("limits share sessions to their project and permission and rechecks revocation and expiry", async () => {
    const route = "/projects/" + projectId + "/share-links";
    const password = "shared secret";
    const anonymous = { ...outsider, cookie: "" };
    const create = async (permission: string, allowAnonymous = false) => {
      const response = await call(owner, "POST", route, {
        permission,
        password,
        allowAnonymous,
        prototype: { boardId, frameId },
        days: 1,
      });
      expect(response.status).toBe(201);
      return (await response.json()) as { id: string; token: string };
    };
    const open = (token: string, secret = password, user = anonymous) =>
      call(user, "POST", "/share-links/open", { token, password: secret, name: "Reviewer" });
    const scoped = (session: string, endpoint = path, content: unknown = body) =>
      fetch(base + endpoint, {
        method: "POST",
        headers: {
          origin: webUrl,
          "content-type": "application/json",
          "x-virta-share": session,
          cookie: owner.cookie,
        },
        body: JSON.stringify({ anchor: { kind: "board", boardId, x: 0, y: 0 }, body: content }),
      });
    expect((await call(guest, "POST", route, { permission: "view" })).status).toBe(403);
    for (const prototype of [{ boardId: "missing00001" }, { boardId, frameId: "missing00002" }]) {
      const response = await call(owner, "POST", route, { permission: "view", prototype });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain("invalid_target");
    }
    const redis = app.get<Redis>(REDIS);
    const view = await create("view");
    const [stored] = await db.select().from(shareLinks).where(eq(shareLinks.id, view.id));
    expect(stored?.tokenHash).toBe(hashToken(view.token));
    expect(stored?.passwordHash).not.toContain(password);
    expect(await (await call(owner, "GET", route)).text()).not.toContain(view.token);
    expect((await open(view.token, "wrong")).status).toBe(403);
    expect((await open(view.token, "wrong")).status).toBe(403);
    const session = async (token: string, user = anonymous) =>
      ((await (await open(token, password, user)).json()) as { session: string }).session;
    const opened = (await (await open(view.token)).json()) as { session: string };
    expect(opened).toMatchObject({ projectId, boardId, frameId });
    const read = opened.session;
    const project = () =>
      fetch(base + "/projects/" + projectId, { headers: { "x-virta-share": read } });
    await redis.expire(shareKey(read), 15);
    expect(await (await project()).json()).toMatchObject({ id: projectId, role: "guest-view" });
    expect(await redis.ttl(shareKey(read))).toBeGreaterThan(3500);
    expect((await scoped(read)).status).toBe(403);
    expect((await call(owner, "DELETE", route + "/" + view.id)).status).toBe(204);
    expect((await open(view.token)).status).toBe(403);
    expect((await project()).status).toBe(401);
    const audit = await db.select().from(auditLog).where(eq(auditLog.target, view.id));
    expect(audit.map((row) => row.action).sort()).toEqual([
      "share.create",
      "share.denied",
      "share.denied",
      "share.open",
      "share.revoke",
    ]);
    expect(
      audit
        .filter((row) => row.action === "share.denied")
        .map((row) => row.meta["reason"])
        .sort(),
    ).toEqual(["revoked", "wrong_password"]);
    expect(JSON.stringify(audit)).not.toContain(view.token);
    expect(JSON.stringify(audit)).not.toContain(password);
    expect((await scoped(read)).status).toBe(401);
    const comment = await create("comment");
    expect(await (await open(comment.token)).json()).toMatchObject({ signIn: true });
    const write = await session(comment.token, outsider);
    const mention = (userId: string) =>
      scoped(write, path, { nodes: [{ type: "mention", userId }] });
    expect((await mention(reader.id)).status).toBe(201);
    expect((await mention(outsider.id)).status).toBe(400);
    expect((await scoped(write, "/projects/" + randomUUID() + "/threads")).status).toBe(403);
    expect((await scoped(write, route)).status).toBe(403);
    await db
      .update(shareLinks)
      .set({ expiresAt: new Date(0) })
      .where(eq(shareLinks.id, comment.id));
    expect((await open(comment.token)).status).toBe(403);
    expect((await scoped(write)).status).toBe(401);
    const named = await create("comment", true);
    const first = await open(named.token);
    const cookie = first.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(cookie).toMatch(/^virta_guest=/);
    const identity = (await first.json()) as { userId: string; session: string };
    expect(await db.select().from(users).where(eq(users.id, identity.userId))).toHaveLength(0);
    const posted = await scoped(identity.session);
    expect(posted.status).toBe(201);
    const thread = (await posted.json()) as { id: string };
    expect(await (await call(owner, "GET", path + "/" + thread.id)).json()).toMatchObject({
      comments: [{ authorId: identity.userId, authorName: "Reviewer", guest: true }],
    });
    expect(
      await (await open(named.token, password, { ...anonymous, cookie })).json(),
    ).toMatchObject({ userId: identity.userId });
    const orphan = randomUUID();
    await db
      .insert(users)
      .values({ id: orphan, name: "Unused", email: "share:" + orphan, createdAt: new Date(0) });
    await db
      .update(users)
      .set({ createdAt: new Date(0) })
      .where(eq(users.id, identity.userId));
    await app.get(ShareLinksService).sweepGuests();
    expect(await db.select().from(users).where(eq(users.id, orphan))).toHaveLength(0);
    expect(await db.select().from(users).where(eq(users.id, identity.userId))).toHaveLength(1);
    for (let i = 0; i < 6; i++) expect((await open(named.token, "wrong")).status).toBe(403);
    expect((await open(named.token, "wrong")).status).toBe(429);
    const locked = await create("view");
    const key = "share-failures:" + locked.id;
    for (let i = 0; i < 29; i++) await redis.zadd(key, Date.now(), String(i));
    expect((await open(locked.token, "wrong")).status).toBe(403);
    const blocked = await open(locked.token);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await redis.ttl(key)).toBeGreaterThan(0);
    expect((await call(outsider, "GET", path)).status).toBe(403);
  });
  it("enforces project permissions and validates bodies, anchors and filter values", async () => {
    const anchor = { kind: "board", boardId, x: 0, y: 0 };
    for (const [user, method, route, input, code] of [
      [guest, "POST", path, { anchor, body }, "forbidden"],
      [outsider, "GET", path, undefined, "forbidden"],
      [owner, "POST", path, { anchor: { ...anchor, x: "bad" }, body }, "validation"],
      [owner, "POST", path, { anchor, body: { nodes: [] } }, "validation"],
      [
        owner,
        "POST",
        path,
        { anchor, body: { nodes: [{ type: "mention", userId: outsider.id }] } },
        "validation",
      ],
      [
        owner,
        "POST",
        path,
        { anchor, body: { nodes: [{ type: "image", assetId: randomUUID() }] } },
        "validation",
      ],
      [owner, "GET", path + "?mine=maybe", undefined, "validation"],
    ] as const) {
      const res = await call(user, method, route, input);
      expect(res.status).toBe(code === "validation" ? 400 : 403);
      expect(await res.json()).toMatchObject({ error: { code } });
    }
  });

  it("attributes agent actions to the token owner and rechecks live scopes", async () => {
    const workspace = await app.get(WorkspacesService).create(owner.id, { name: "Agent actions" });
    const project = await app
      .get(ProjectsService)
      .create(workspace.id, owner.id, { name: "Draft" });
    const proof = generateAgentSessionSecret(),
      tokenId = randomUUID(),
      id = randomUUID();
    await db.insert(apiTokens).values({
      id: tokenId,
      userId: owner.id,
      workspaceId: workspace.id,
      scopes: ["read", "comment", "write"],
      name: "Studio",
      hash: randomUUID(),
    });
    await db
      .insert(agentSessions)
      .values({ id, tokenId, projectId: project.id, secretHash: proof.hash, clientName: "Studio" });
    const invoke = (action: string, data: unknown, secret = proof.secret) =>
      fetch(base + "/agent-actions/" + id + "/" + action, {
        method: "POST",
        headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
        body: JSON.stringify(data),
      });
    const state = await loadDocState(db, project.rootDocId);
    if (!state) throw new Error("Missing root");
    const doc = new Y.Doc();
    applyStoredDoc(doc, state);
    const anchor = {
      kind: "board",
      boardId: Object.keys(projectDoc(doc).boards.toJSON())[0],
      x: 1,
      y: 2,
    };
    doc.destroy();
    expect(
      (await invoke("comment.create", { anchor, body }, generateAgentSessionSecret().secret))
        .status,
    ).toBe(403);
    const created = await invoke("comment.create", { anchor, body });
    expect(created.status).toBe(201);
    const { id: threadId } = (await created.json()) as { id: string };
    expect((await invoke("comment.reply", { threadId, body })).status).toBe(201);
    const url = "/projects/" + project.id + "/threads/" + threadId;
    const message = { authorId: owner.id, authorKind: "agent", body };
    expect(await (await call(owner, "GET", url)).json()).toMatchObject({
      comments: [message, message],
    });
    expect(await (await invoke("comment.resolve", { threadId })).json()).toMatchObject({
      status: "resolved",
      resolvedBy: owner.id,
    });
    const version = await invoke("version.create", { name: "First", description: "Review" });
    expect(version.status).toBe(201);
    const { id: versionId } = (await version.json()) as { id: string };
    expect(
      await db.select().from(projectVersions).where(eq(projectVersions.id, versionId)),
    ).toMatchObject([
      {
        projectId: project.id,
        kind: "named",
        name: "First",
        description: "Review",
        createdBy: owner.id,
      },
    ]);
    expect(await db.select().from(auditLog).where(eq(auditLog.target, versionId))).toMatchObject([
      { actorKind: "agent", actorId: owner.id, action: "version.create" },
    ]);
    await db
      .update(apiTokens)
      .set({ scopes: ["read", "write"] })
      .where(eq(apiTokens.id, tokenId));
    const denied = await invoke("comment.resolve", { threadId });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "forbidden" } });
  }, 30000);

  it("isolates two MCP owners across comments, inbox, settings, sharing and workshops", async () => {
    const adminUser = await account(),
      viewer = await account();
    const workspace = await app.get(WorkspacesService).create(adminUser.id, { name: "Workshop" });
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: workspace.id, userId: viewer.id, role: "viewer" });
    const project = await app
      .get(ProjectsService)
      .create(workspace.id, adminUser.id, { name: "Votes" });
    const stored = await loadDocState(db, project.rootDocId);
    if (!stored) throw new Error("Missing root");
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    const rootDoc = projectDoc(doc);
    const board = BoardId.parse(rootDoc.boards.ids()[0]);
    const sectionId = "section00001",
      nodeId = "sticky000001";
    const box = { x: 0, y: 0, w: 200, h: 200, rotation: 0, locked: false };
    for (const node of [
      { id: sectionId, type: "section", role: "default", fill: "#fff" },
      { id: nodeId, type: "sticky", parentId: sectionId, text: "Idea", color: "yellow" },
    ]) {
      addNode(rootDoc, board, Node.parse({ ...box, ...node }), "system");
    }
    await db
      .insert(docCheckpoints)
      .values({ docId: project.rootDocId, state: Y.encodeStateAsUpdate(doc), uptoUpdateId: 0n });
    doc.destroy();
    async function connect(userId: string, sharing = true) {
      const { secret, hash, prefix } = generateApiToken();
      const tokenId = randomUUID(),
        id = randomUUID(),
        proof = generateAgentSessionSecret();
      await db.insert(apiTokens).values({
        id: tokenId,
        userId,
        workspaceId: workspace.id,
        name: "Studio",
        hash,
        prefix,
        scopes: sharing ? ["read", "write", "comment", "shareLinks"] : ["read", "write", "comment"],
      });
      await db.insert(agentSessions).values({
        id,
        tokenId,
        projectId: project.id,
        secretHash: proof.hash,
        clientName: "Studio",
      });
      const resource = base + "/mcp";
      const authenticate = createBearerAuthenticate({
        resource,
        clientKey: () => userId,
        verifier: { verify: (token) => findMcpCredential(db, token, resource) },
      });
      const actor = await authenticate({
        headers: { authorization: "Bearer " + secret },
      } as IncomingMessage);
      const sessions = {
        forProject: () =>
          Promise.resolve({ id, sessionSecret: proof.secret, audit: () => Promise.resolve() }),
      };
      const registry = new ToolRegistry({
        sessions: sessions as unknown as NonNullable<ToolRegistryOptions["sessions"]>,
      });
      registerWorkspaceTools(registry, { apiUrl: base });
      registerCommentWrites(registry, { apiUrl: base });
      return async (tool: string, input: Record<string, unknown> = {}) =>
        (await registry.call(tool, input, actor)).structuredContent as Record<string, unknown>;
    }
    const editor = await connect(adminUser.id),
      viewerCall = await connect(viewer.id),
      limited = await connect(adminUser.id, false);
    const target = { projectId: project.id };
    const anchor = { kind: "board", boardId: board, x: 2, y: 3 };
    const created = await editor("comment.create", { ...target, anchor, body });
    const thread = { ...target, threadId: created["threadId"] };
    const message = { ...thread, commentId: created["commentId"] };
    expect((await editor("comment.people", target))["people"]).toContainEqual({
      id: viewer.id,
      name: "Reader",
    });
    expect(await viewerCall("comment.update", { ...message, delete: true })).toMatchObject({
      code: "forbidden",
    });
    const human = (await (
      await call(adminUser, "POST", "/projects/" + project.id + "/threads", { anchor, body })
    ).json()) as { id: string; comment: { id: string } };
    expect(
      await editor("comment.update", {
        ...target,
        threadId: human.id,
        commentId: human.comment.id,
        body,
      }),
    ).toMatchObject({ code: "forbidden" });
    expect(await editor("comment.update", { ...message, body })).toMatchObject({
      authorKind: "agent",
    });
    expect(await viewerCall("comment.react", { ...message, emoji: "👍", on: true })).toMatchObject({
      reactions: [{ userId: viewer.id }],
    });
    expect(await editor("comment.resolve", thread)).toMatchObject({ status: "resolved" });
    expect(await viewerCall("comment.reopen", thread)).toMatchObject({ status: "open" });
    expect(await viewerCall("comment.markRead", thread)).toEqual({ read: true });
    expect(await editor("comment.update", { ...message, delete: true })).toEqual({ deleted: true });
    const notice = await app.get(NotificationsService).notify(viewer.id, "test", {});
    expect(await viewerCall("notification.list", { unread: true })).toMatchObject({
      unread: 1,
      items: [{ id: notice.id }],
    });
    expect(await editor("notification.read", { id: notice.id })).toMatchObject({
      code: "not_found",
    });
    expect(await viewerCall("notification.read", { id: notice.id })).toEqual({ updated: 1 });
    expect(await viewerCall("notification.read", { id: notice.id })).toEqual({ updated: 0 });
    await app.get(NotificationsService).notify(viewer.id, "test", {});
    expect(await viewerCall("notification.read", { all: true })).toEqual({ updated: 1 });
    expect(await viewerCall("notification.list", { unread: true })).toMatchObject({
      unread: 0,
      items: [],
    });
    const patch = {
      locale: "en",
      uiPrefs: { theme: "dark" },
      notifications: { digest: "daily", hour: 9 },
    };
    expect(await viewerCall("preferences.update", patch)).toMatchObject(patch);
    expect(await editor("preferences.get")).toMatchObject({ locale: "it" });
    const share = { ...target, permission: "comment", allowAnonymous: true, password: "protected" };
    for (const denied of [limited, viewerCall])
      expect(await denied("shareLink.create", share)).toMatchObject({ code: "forbidden" });
    const secondWorkspace = await app
      .get(WorkspacesService)
      .create(adminUser.id, { name: "Separate workspace" });
    const outside = await app
      .get(ProjectsService)
      .create(secondWorkspace.id, adminUser.id, { name: "Separate project" });
    expect(await editor("shareLink.create", { ...share, projectId: outside.id })).toMatchObject({
      code: "forbidden",
    });
    const link = await editor("shareLink.create", share);
    expect(link["url"]).toContain("/s#");
    expect(link["warning"]).toContain("without signing in");
    expect(JSON.stringify(link)).not.toContain(share.password);
    const { links } = (await editor("shareLink.list", target)) as { links: { id: string }[] };
    expect(await editor("shareLink.revoke", { ...target, linkId: links[0]?.id })).toEqual({
      revoked: true,
    });
    expect(await editor("shareLink.list", target)).toEqual({ links: [] });
    const canvas = { ...target, boardId: board };
    const ballot = { ...canvas, sectionId };
    expect(await viewerCall("workshop.vote", { ...ballot, action: "start" })).toMatchObject({
      code: "forbidden",
    });
    expect(
      await editor("workshop.vote", {
        ...canvas,
        action: "start",
        selectedIds: [nodeId],
        votesPerUser: 2,
      }),
    ).toMatchObject({
      active: true,
      votesPerUser: 2,
    });
    expect(await viewerCall("workshop.vote", { ...ballot, action: "vote", nodeId })).toMatchObject({
      code: "forbidden",
    });
    expect(await viewerCall("workshop.vote", { ...ballot, action: "end" })).toMatchObject({
      code: "forbidden",
    });
    expect(await editor("workshop.vote", { ...canvas, action: "vote", nodeId })).toMatchObject({
      total: 1,
    });
    expect(await editor("workshop.vote", { ...ballot, action: "end" })).toMatchObject({
      active: false,
      total: 1,
    });
    expect(
      await viewerCall("workshop.timer", { ...canvas, action: "start", seconds: 120 }),
    ).toMatchObject({ code: "forbidden" });
    expect(
      await editor("workshop.timer", { ...canvas, action: "start", seconds: 120 }),
    ).toMatchObject({ timer: { durationMs: 120000 } });
    expect(await viewerCall("workshop.timer", { ...canvas, action: "stop" })).toMatchObject({
      code: "forbidden",
    });
    expect(await limited("workshop.timer", { ...canvas, action: "pause" })).toMatchObject({
      timer: { startedBy: adminUser.id, endsAt: null },
    });
  }, 30000);
});
