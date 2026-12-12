import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import {
  addPage,
  componentSourceDoc,
  componentSourceDocId,
  componentSourceToJSON,
  createComponent,
  newId,
  pageSourceDoc,
  projectDoc,
  type DocId,
} from "@virta/schema";
import {
  applyStoredDoc,
  createDb,
  docs,
  docUpdates,
  loadDocState,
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

  it("creates a source holding a copy, once, and refuses an oversized one", async () => {
    const { editor, project } = await setup();
    const componentId = newId<"ComponentId">();
    const copy = { template: '<b data-vid="r0000001">Hi</b>', css: "b { color: red; }", js: "" };
    const path = `/projects/${project.id}/components`;
    const res = await call(editor.cookie, "POST", path, { componentId, source: copy });
    expect(res.status).toBe(201);
    const { sourceDocId } = (await res.json()) as { sourceDocId: string };
    const read = async () => {
      const stored = await loadDocState(db, sourceDocId);
      if (!stored) throw new Error("Component source not stored");
      const source = new Y.Doc();
      applyStoredDoc(source, stored);
      return componentSourceToJSON(source);
    };
    expect(await read()).toEqual(copy);
    // Asking again never overwrites the existing source.
    const again = await call(editor.cookie, "POST", path, {
      componentId,
      source: { template: "<i>other</i>", css: "", js: "" },
    });
    expect(again.status).toBe(201);
    expect(await read()).toEqual(copy);
    const big = await call(editor.cookie, "POST", path, {
      componentId: newId<"ComponentId">(),
      source: { template: "x".repeat(100_001), css: "", js: "" },
    });
    expect([400, 413]).toContain(big.status);
  });

  /** Applies `edit` to the persisted state of `docId` and stores the update, as collab would. */
  const editStored = async (docId: string, actorId: string, edit: (doc: Y.Doc) => void) => {
    const stored = await loadDocState(db, docId);
    if (!stored) throw new Error(`Doc ${docId} not found`);
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    const updates: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => updates.push(update));
    edit(doc);
    for (const update of updates) {
      await db
        .insert(docUpdates)
        .values({ docId, update: Buffer.from(update), actorId, actorKind: "user" });
    }
  };

  const createSource = async (
    cookie: string,
    projectId: string,
    kind: "pages" | "components",
    body?: unknown,
  ) => {
    const res = await call(cookie, "POST", `/projects/${projectId}/${kind}`, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { sourceDocId: string }).sourceDocId;
  };

  const countOf = (cookie: string, projectId: string, componentId: string) =>
    call(cookie, "GET", `/projects/${projectId}/components/${componentId}/instances`);

  it("counts instances in sources nobody has open, across pages and components", async () => {
    const { owner, viewer, project } = await setup();
    const buttonId = newId<"ComponentId">();
    const cardId = newId<"ComponentId">();
    await createSource(owner.cookie, project.id, "components", { componentId: buttonId });
    const cardSource = await createSource(owner.cookie, project.id, "components", {
      componentId: cardId,
    });
    const pageSource = await createSource(owner.cookie, project.id, "pages");
    let prefix = "";
    await editStored(project.rootDocId, owner.id, (doc) => {
      const accessor = projectDoc(doc);
      prefix = String(accessor.library.get("prefix"));
      const button = createComponent(
        accessor,
        { id: buttonId, tag: `${prefix}-button`, name: "Button" },
        {},
        "user",
      );
      if (!button.ok) throw new Error(button.error);
      const card = createComponent(
        accessor,
        {
          id: cardId,
          tag: `${prefix}-card`,
          name: "Card",
          slots: [{ name: "action", default: `<${prefix}-button></${prefix}-button>` }],
        },
        {},
        "user",
      );
      if (!card.ok) throw new Error(card.error);
      // A client naming another document as the card's source changes nothing.
      accessor.library.record("components")?.at(cardId)?.y.set("sourceDocId", pageSource);
      addPage(
        accessor,
        {
          id: newId<"PageId">(),
          name: "Home",
          sourceDocId: pageSource as DocId,
          meta: { tags: [] },
          attachments: [],
          datasets: {},
          kind: "screen",
          deterministic: true,
        },
        "user",
      );
    });
    // Instances only in persisted sources: a page and another component's template.
    await editStored(pageSource, owner.id, (doc) =>
      pageSourceDoc(doc).replace(
        "html",
        `<main><${prefix}-button></${prefix}-button></main>`,
        "user",
      ),
    );
    await editStored(cardSource, owner.id, (doc) =>
      componentSourceDoc(doc).replace(
        "template",
        `<div><${prefix}-button></${prefix}-button><slot></slot></div>`,
        "user",
      ),
    );

    const res = await countOf(viewer.cookie, project.id, buttonId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ instances: 3 });

    // Every component at once, the same counts, with an etag of the state counted.
    const countsPath = `/projects/${project.id}/components/instance-counts`;
    const all = await call(viewer.cookie, "GET", countsPath);
    expect(all.status).toBe(200);
    expect(await all.json()).toEqual({ [buttonId]: 3, [cardId]: 0 });
    const etag = all.headers.get("etag") ?? "";
    expect(etag).not.toBe("");
    const again = await fetch(`${base}${countsPath}`, {
      headers: { cookie: viewer.cookie, "if-none-match": etag },
    });
    expect(again.status).toBe(304);
    // An edit of a source changes the etag and the counts.
    await editStored(pageSource, owner.id, (doc) =>
      pageSourceDoc(doc).replace(
        "html",
        `<main><${prefix}-button></${prefix}-button><${prefix}-card></${prefix}-card></main>`,
        "user",
      ),
    );
    const changed = await fetch(`${base}${countsPath}`, {
      headers: { cookie: viewer.cookie, "if-none-match": etag },
    });
    expect(changed.status).toBe(200);
    expect(changed.headers.get("etag")).not.toBe(etag);
    expect(await changed.json()).toEqual({ [buttonId]: 3, [cardId]: 1 });
    // Removing an instance is a delete only (the state vector stays): a new etag, a lower count.
    const before = changed.headers.get("etag") ?? "";
    await editStored(pageSource, owner.id, (doc) => {
      const html = doc.getText("html");
      const card = `<${prefix}-card></${prefix}-card>`;
      html.delete(html.toJSON().indexOf(card), card.length);
    });
    const removed = await fetch(`${base}${countsPath}`, {
      headers: { cookie: viewer.cookie, "if-none-match": `W/${before}` },
    });
    expect(removed.status).toBe(200);
    expect(removed.headers.get("etag")).not.toBe(before);
    expect(await removed.json()).toEqual({ [buttonId]: 3, [cardId]: 0 });
    // A weak validator of the current etag still matches.
    const weak = await fetch(`${base}${countsPath}`, {
      headers: { cookie: viewer.cookie, "if-none-match": `W/${removed.headers.get("etag") ?? ""}` },
    });
    expect(weak.status).toBe(304);

    // A component whose source the API never created: its template cannot be read, so the
    // count fails rather than reporting what it could read.
    await editStored(project.rootDocId, owner.id, (doc) => {
      const created = createComponent(
        projectDoc(doc),
        { id: newId<"ComponentId">(), tag: `${prefix}-ghost`, name: "Ghost" },
        {},
        "user",
      );
      if (!created.ok) throw new Error(created.error);
    });
    const incomplete = await countOf(viewer.cookie, project.id, buttonId);
    expect(incomplete.status).toBe(409);
    expect(await errorCode(incomplete)).toBe("conflict");

    expect((await countOf(owner.cookie, project.id, "comp00000404")).status).toBe(404);
    expect((await call(owner.cookie, "GET", countsPath)).status).toBe(409);
    const outsider = await signIn();
    expect((await countOf(outsider.cookie, project.id, buttonId)).status).toBe(403);
    expect((await call(outsider.cookie, "GET", countsPath)).status).toBe(403);
  });

  it("fails the count when a page has no source of this project", async () => {
    const { owner, project } = await setup();
    const buttonId = newId<"ComponentId">();
    await createSource(owner.cookie, project.id, "components", { componentId: buttonId });
    // Another project's page source: not a source of this project.
    const other = await setup();
    const foreign = await createSource(other.owner.cookie, other.project.id, "pages");
    await editStored(project.rootDocId, owner.id, (doc) => {
      const accessor = projectDoc(doc);
      const prefix = String(accessor.library.get("prefix"));
      const button = createComponent(
        accessor,
        { id: buttonId, tag: `${prefix}-button`, name: "Button" },
        {},
        "user",
      );
      if (!button.ok) throw new Error(button.error);
      addPage(
        accessor,
        {
          id: newId<"PageId">(),
          name: "Elsewhere",
          sourceDocId: foreign as DocId,
          meta: { tags: [] },
          attachments: [],
          datasets: {},
          kind: "screen",
          deterministic: true,
        },
        "user",
      );
    });
    const res = await countOf(owner.cookie, project.id, buttonId);
    expect(res.status).toBe(409);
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
