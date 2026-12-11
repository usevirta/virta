import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { componentSourceDocId, componentSourceToJSON, newId } from "@virta/schema";
import { applyStoredDoc, createDb, docs, loadDocState, type Db } from "@virta/schema/db";
import { eq } from "drizzle-orm";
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

describe("components", () => {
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
    return { owner, editor, viewer, project };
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

  it("requires authentication", async () => {
    expect((await call(undefined, "POST", `/projects/${randomUUID()}/components`)).status).toBe(
      401,
    );
  });

  it("creates a component source subdocument under the project doc that its lock covers", async () => {
    const { editor, viewer, project } = await setup();
    const componentId = newId<"ComponentId">();
    const res = await call(editor.cookie, "POST", `/projects/${project.id}/components`, {
      componentId,
    });
    expect(res.status).toBe(201);
    const { sourceDocId } = (await res.json()) as { sourceDocId: string };
    // Its id derives from the project document and the component id, and asking again (a
    // component deleted then created again with its id) returns the same source.
    expect(sourceDocId).toBe(componentSourceDocId(project.rootDocId, componentId));
    const again = await call(editor.cookie, "POST", `/projects/${project.id}/components`, {
      componentId,
    });
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual({ sourceDocId });

    const [row] = await db.select().from(docs).where(eq(docs.id, sourceDocId));
    expect(row).toMatchObject({
      kind: "component",
      ownerId: project.id,
      parentDocId: project.rootDocId,
    });
    const stored = await loadDocState(db, sourceDocId);
    if (!stored) throw new Error("Component source not stored");
    const source = new Y.Doc();
    applyStoredDoc(source, stored);
    expect(componentSourceToJSON(source)).toEqual({ template: "", css: "", js: "" });

    // The master is locked like a page: one editor at a time, by the source document id.
    const lock = await call(editor.cookie, "POST", `/projects/${project.id}/locks/${sourceDocId}`);
    expect(lock.status).toBe(200);
    const other = await call(viewer.cookie, "POST", `/projects/${project.id}/locks/${sourceDocId}`);
    expect(other.status).toBe(403);
  });

  it("allows only roles with editProject", async () => {
    const { viewer, project } = await setup();
    const outsider = await signIn();
    const body = { componentId: newId<"ComponentId">() };
    for (const user of [viewer, outsider]) {
      const res = await call(user.cookie, "POST", `/projects/${project.id}/components`, body);
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe("forbidden");
    }
    expect(
      (await call(viewer.cookie, "POST", `/projects/not-a-uuid/components`, body)).status,
    ).toBe(400);
    const invalid = { componentId: "not a component id" };
    expect(
      (await call(viewer.cookie, "POST", `/projects/${project.id}/components`, invalid)).status,
    ).toBe(400);
  });
});
