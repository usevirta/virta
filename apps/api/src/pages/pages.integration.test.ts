import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { createPageSourceDoc, pageSourceToJSON } from "@virta/schema";
import {
  applyStoredDoc,
  createDb,
  docs,
  docUpdates,
  loadDocState,
  projectGuests,
  type Db,
} from "@virta/schema/db";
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

describe("pages", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.2`;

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

  type Project = { id: string; rootDocId: string };

  /** Owner creates a workspace with an editor and a viewer, and a project in it. */
  const setup = async () => {
    const owner = await signIn();
    const editor = await signIn();
    const viewer = await signIn();
    const workspace = (await (
      await call(owner.cookie, "POST", "/workspaces", { name: "Studio" })
    ).json()) as {
      id: string;
    };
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
    const project = (await created.json()) as Project;
    return { owner, editor, viewer, project };
  };

  const createPage = async (cookie: string, projectId: string) => {
    const res = await call(cookie, "POST", `/projects/${projectId}/pages`);
    expect(res.status).toBe(201);
    return ((await res.json()) as { sourceDocId: string }).sourceDocId;
  };

  const readSource = async (docId: string) => {
    const stored = await loadDocState(db, docId);
    if (!stored) throw new Error(`Doc ${docId} not found`);
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    return pageSourceToJSON(doc);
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
    const id = randomUUID();
    expect((await call(undefined, "POST", `/projects/${id}/pages`)).status).toBe(401);
    expect((await call(undefined, "POST", `/projects/${id}/pages/${id}/duplicate`)).status).toBe(
      401,
    );
  });

  it("creates a page docs row linked to the project doc with an empty source", async () => {
    const { editor, project } = await setup();
    const sourceDocId = await createPage(editor.cookie, project.id);

    const [row] = await db.select().from(docs).where(eq(docs.id, sourceDocId));
    expect(row).toMatchObject({
      kind: "page",
      ownerId: project.id,
      parentDocId: project.rootDocId,
    });
    expect(await readSource(sourceDocId)).toEqual({ html: "", css: "", js: "", managedCss: "" });
  });

  it("duplicates a page source with identical sources and vids, including unmerged updates", async () => {
    const { owner, editor, project } = await setup();
    const sourceDocId = await createPage(owner.cookie, project.id);
    const content = {
      html: '<main data-vid="a1b2c3d4"><h1 data-vid="e5f6g7h8">Hello</h1></main>',
      css: "h1 { margin: 0; }",
      js: "document.body.dataset.ready = 'yes';",
      managedCss: ".virta-e5f6g7h8 { color: blue; }",
    };
    await db.insert(docUpdates).values({
      docId: sourceDocId,
      update: Buffer.from(Y.encodeStateAsUpdate(createPageSourceDoc(content, "user"))),
      actorId: owner.id,
      actorKind: "user",
    });

    const res = await call(
      editor.cookie,
      "POST",
      `/projects/${project.id}/pages/${sourceDocId}/duplicate`,
    );
    expect(res.status).toBe(201);
    const copyId = ((await res.json()) as { sourceDocId: string }).sourceDocId;
    expect(copyId).not.toBe(sourceDocId);

    const [row] = await db.select().from(docs).where(eq(docs.id, copyId));
    expect(row).toMatchObject({
      kind: "page",
      ownerId: project.id,
      parentDocId: project.rootDocId,
    });
    expect(await readSource(copyId)).toEqual(content);
    expect(await readSource(sourceDocId)).toEqual(content);
  });

  it("refuses to duplicate a doc that is not a page of the project", async () => {
    const { owner, project } = await setup();
    const other = await setup();
    const foreign = await createPage(other.owner.cookie, other.project.id);

    for (const target of [foreign, project.rootDocId, randomUUID()]) {
      const res = await call(
        owner.cookie,
        "POST",
        `/projects/${project.id}/pages/${target}/duplicate`,
      );
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe("not_found");
    }
    expect(
      (await call(owner.cookie, "POST", `/projects/${project.id}/pages/not-a-uuid/duplicate`))
        .status,
    ).toBe(400);
  });

  it("allows only roles with editProject", async () => {
    const { owner, viewer, project } = await setup();
    const sourceDocId = await createPage(owner.cookie, project.id);
    const outsider = await signIn();
    const guests = await Promise.all(
      (["view", "comment", "edit"] as const).map(async (permission) => {
        const guest = await signIn();
        await db
          .insert(projectGuests)
          .values({ projectId: project.id, userId: guest.id, permission, invitedBy: owner.id });
        return { guest, permission };
      }),
    );

    const denied = [
      viewer,
      outsider,
      ...guests.filter((g) => g.permission !== "edit").map((g) => g.guest),
    ];
    for (const user of denied) {
      const create = await call(user.cookie, "POST", `/projects/${project.id}/pages`);
      expect(create.status).toBe(403);
      expect(await errorCode(create)).toBe("forbidden");
      const duplicate = await call(
        user.cookie,
        "POST",
        `/projects/${project.id}/pages/${sourceDocId}/duplicate`,
      );
      expect(duplicate.status).toBe(403);
    }

    const guestEditor = guests.find((g) => g.permission === "edit")?.guest;
    if (!guestEditor) throw new Error("No edit guest");
    await createPage(guestEditor.cookie, project.id);
    const duplicate = await call(
      guestEditor.cookie,
      "POST",
      `/projects/${project.id}/pages/${sourceDocId}/duplicate`,
    );
    expect(duplicate.status).toBe(201);
    expect((await call(owner.cookie, "POST", `/projects/${randomUUID()}/pages`)).status).toBe(403);
  });
});
