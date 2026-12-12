import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Test } from "@nestjs/testing";
import { addNode, BoardId, Node, projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  createDb,
  docCheckpoints,
  loadDocState,
  migrateDb,
  projectGuests,
  users,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { parseProjectEventEnvelope, PROJECT_EVENTS_CHANNEL } from "@virta/schema/project-events";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { AppModule } from "../app.module";
import { SessionService } from "../auth/session.service";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import { ProjectsService } from "../projects/projects.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import type { NestExpressApplication } from "@nestjs/platform-express";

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
});
