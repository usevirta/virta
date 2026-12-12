import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { componentSourceDocId, newId, projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  auditLog,
  createDb,
  docs,
  libraries,
  loadDocState,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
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

async function readMailText(to: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const query = new URLSearchParams({ query: `to:"${to}"` });
    const res = await fetch(`${mailApi}/search?${query.toString()}`);
    const body = (await res.json()) as { messages: { ID: string }[] };
    const newest = body.messages[0];
    if (newest) {
      return ((await (await fetch(`${mailApi}/message/${newest.ID}`)).json()) as { Text: string })
        .Text;
    }
    await delay(100);
  }
  throw new Error(`No email for ${to}`);
}

describe("libraries", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.3`;

  const call = (cookie: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const signIn = async () => {
    const address = email();
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip() },
      body: JSON.stringify({ email: address }),
    });
    expect(res.status).toBe(202);
    const link = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+)/.exec(
      await readMailText(address),
    )?.[1];
    const url = new URL(link ?? "");
    const verified = await fetch(`${base}${url.pathname}${url.search}`, { redirect: "manual" });
    const header = verified.headers.getSetCookie().find((c) => c.startsWith("virta_session="));
    if (!header) throw new Error("No session cookie");
    const cookie = header.split(";")[0] ?? "";
    const profile = (await (await call(cookie, "GET", "/auth/me")).json()) as { id: string };
    return { cookie, id: profile.id, email: address };
  };

  const errorCode = async (res: Response) =>
    ((await res.json()) as { error: { code: string } }).error.code;

  /** Owner creates a workspace with an editor and a viewer, and a project in it. */
  const setup = async () => {
    const owner = await signIn();
    const editor = await signIn();
    const viewer = await signIn();
    const workspace = (await (
      await call(owner.cookie, "POST", "/workspaces", { name: "Studio" })
    ).json()) as { id: string };
    for (const [member, role] of [
      [editor, "editor"],
      [viewer, "viewer"],
    ] as const) {
      const res = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/members`, {
        email: member.email,
        role,
      });
      expect(res.status).toBe(201);
    }
    const created = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
      name: "Landing",
    });
    expect(created.status).toBe(201);
    const project = (await created.json()) as { id: string; rootDocId: string };
    return { owner, editor, viewer, project, workspaceId: workspace.id };
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      REDIS_KEY_PREFIX: `test-${randomUUID()}:`,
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

  type Library = { id: string; docId: string; prefix: string; name: string; role: string };

  const createLibrary = async (cookie: string, workspaceId: string, body: unknown) =>
    call(cookie, "POST", `/workspaces/${workspaceId}/libraries`, body);

  it("creates a workspace library with its own document holding the prefix", async () => {
    const { editor, viewer, workspaceId } = await setup();
    const res = await createLibrary(editor.cookie, workspaceId, {
      name: "Acme UI",
      prefix: "acme",
    });
    expect(res.status).toBe(201);
    const library = (await res.json()) as Library & { latestVersion: number | null };
    expect(library).toMatchObject({
      name: "Acme UI",
      prefix: "acme",
      role: "editor",
      latestVersion: null,
    });

    const [doc] = await db.select().from(docs).where(eq(docs.id, library.docId));
    expect(doc).toMatchObject({ kind: "library", ownerId: library.id, parentDocId: null });
    const stored = await loadDocState(db, library.docId);
    if (!stored) throw new Error("Library doc not stored");
    const draft = new Y.Doc();
    applyStoredDoc(draft, stored);
    expect(projectDoc(draft).library.get("prefix")).toBe("acme");

    // Every member sees it; guests and strangers do not.
    const listed = (await (
      await call(viewer.cookie, "GET", `/workspaces/${workspaceId}/libraries`)
    ).json()) as Library[];
    expect(listed.map((l) => [l.id, l.role])).toEqual([[library.id, "viewer"]]);
    const stranger = await signIn();
    expect((await call(stranger.cookie, "GET", `/libraries/${library.id}`)).status).toBe(403);
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "library.create")));
    expect(audit).toMatchObject({ target: library.id });
  });

  it("refuses a prefix another library of the workspace uses, and a reserved one", async () => {
    const { owner, workspaceId } = await setup();
    expect(
      (await createLibrary(owner.cookie, workspaceId, { name: "A", prefix: "acme" })).status,
    ).toBe(201);
    const twin = await createLibrary(owner.cookie, workspaceId, { name: "B", prefix: "acme" });
    expect(twin.status).toBe(409);
    expect(await errorCode(twin)).toBe("conflict");
    expect(
      (await createLibrary(owner.cookie, workspaceId, { name: "C", prefix: "virta" })).status,
    ).toBe(400);
    // Prefixes are per workspace.
    const other = await setup();
    expect(
      (await createLibrary(other.owner.cookie, other.workspaceId, { name: "A", prefix: "acme" }))
        .status,
    ).toBe(201);
  });

  it("lets viewers read but never edit a library", async () => {
    const { owner, viewer, workspaceId } = await setup();
    expect(
      (await createLibrary(viewer.cookie, workspaceId, { name: "V", prefix: "view" })).status,
    ).toBe(403);
    const library = (await (
      await createLibrary(owner.cookie, workspaceId, { name: "Acme UI", prefix: "acme" })
    ).json()) as Library;
    expect((await call(viewer.cookie, "GET", `/libraries/${library.id}`)).status).toBe(200);
    const componentId = newId<"ComponentId">();
    for (const [method, path, body] of [
      ["PATCH", `/libraries/${library.id}`, { name: "Mine" }],
      ["DELETE", `/libraries/${library.id}`, undefined],
      ["POST", `/libraries/${library.id}/components`, { componentId }],
    ] as const) {
      const res = await call(viewer.cookie, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await errorCode(res)).toBe("forbidden");
    }
  });

  it("creates component sources under the library document, locked per library", async () => {
    const { editor, viewer, workspaceId } = await setup();
    const library = (await (
      await createLibrary(editor.cookie, workspaceId, { name: "Acme UI", prefix: "acme" })
    ).json()) as Library;
    const componentId = newId<"ComponentId">();
    const res = await call(editor.cookie, "POST", `/libraries/${library.id}/components`, {
      componentId,
    });
    expect(res.status).toBe(201);
    const { sourceDocId } = (await res.json()) as { sourceDocId: string };
    expect(sourceDocId).toBe(componentSourceDocId(library.docId, componentId));
    const [row] = await db.select().from(docs).where(eq(docs.id, sourceDocId));
    expect(row).toMatchObject({
      kind: "component",
      ownerId: library.id,
      parentDocId: library.docId,
    });

    const lock = await call(editor.cookie, "POST", `/libraries/${library.id}/locks/${sourceDocId}`);
    expect(lock.status).toBe(200);
    const held = await call(viewer.cookie, "POST", `/libraries/${library.id}/locks/${sourceDocId}`);
    expect(held.status).toBe(403);
    const listed = (await (
      await call(viewer.cookie, "GET", `/libraries/${library.id}/locks`)
    ).json()) as { locks: { objectId: string }[] };
    expect(listed.locks.map((l) => l.objectId)).toEqual([sourceDocId]);
  });

  it("renames, and deletes only an unlinked library with its documents", async () => {
    const { editor, project, workspaceId } = await setup();
    const library = (await (
      await createLibrary(editor.cookie, workspaceId, { name: "Acme UI", prefix: "acme" })
    ).json()) as Library;
    const renamed = await call(editor.cookie, "PATCH", `/libraries/${library.id}`, {
      name: "Acme",
    });
    expect(((await renamed.json()) as Library).name).toBe("Acme");
    const componentId = newId<"ComponentId">();
    await call(editor.cookie, "POST", `/libraries/${library.id}/components`, { componentId });

    await db.insert(projectLibraryLinks).values({ projectId: project.id, libraryId: library.id });
    const linked = await call(editor.cookie, "DELETE", `/libraries/${library.id}`);
    expect(linked.status).toBe(409);
    expect(await errorCode(linked)).toBe("conflict");
    expect((await call(editor.cookie, "GET", `/workspaces/${workspaceId}/libraries`)).ok).toBe(
      true,
    );

    await db.delete(projectLibraryLinks).where(eq(projectLibraryLinks.libraryId, library.id));
    expect((await call(editor.cookie, "DELETE", `/libraries/${library.id}`)).status).toBe(200);
    expect(await db.select().from(libraries).where(eq(libraries.id, library.id))).toEqual([]);
    expect(await db.select().from(docs).where(eq(docs.ownerId, library.id))).toEqual([]);
    // The prefix is free again.
    expect(
      (await createLibrary(editor.cookie, workspaceId, { name: "Again", prefix: "acme" })).status,
    ).toBe(201);
  });
});
