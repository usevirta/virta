import "reflect-metadata";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { Test } from "@nestjs/testing";
import { createPageSourceDoc, documentName, pageSourceDoc, pageSourceToJSON } from "@virta/schema";
import {
  applyStoredDoc,
  createDb,
  docs,
  docUpdates,
  loadDocState,
  projectGuests,
  type Db,
} from "@virta/schema/db";
import { docFlushKeys, parseDocFlushRequest } from "@virta/schema/doc-flush";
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
const WEB_URL = "http://localhost:5180";
// Flush channels are shared by every logical database: a prefix of its own keeps this test and a
// running dev stack from answering each other.
const REDIS_KEY_PREFIX = `test-${randomUUID()}:`;
const flushKeys = docFlushKeys(REDIS_KEY_PREFIX);

async function waitFor(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await delay(20);
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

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

  it("scopes named version creation, listing and management to the project and role", async () => {
    const { project, editor, viewer } = await setup();
    const path = "/projects/" + project.id + "/versions";
    expect((await call(viewer.cookie, "POST", path, { name: "Review" })).status).toBe(403);
    const created = await call(editor.cookie, "POST", path, {
      name: "Review",
      description: "First pass",
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const list = await call(viewer.cookie, "GET", path + "?kind=named&limit=1");
    expect(await list.json()).toMatchObject({
      items: [{ id, name: "Review", description: "First pass" }],
    });
    const latest = await call(editor.cookie, "POST", path, { name: "Second" });
    const newest = (await latest.json()) as { id: string };
    const firstPage = (await (await call(viewer.cookie, "GET", path + "?limit=1")).json()) as {
      items: { id: string }[];
      nextCursor: string;
    };
    expect(firstPage.items.map((v) => v.id)).toEqual([newest.id]);
    const secondPage = await call(
      viewer.cookie,
      "GET",
      path + "?limit=1&cursor=" + encodeURIComponent(firstPage.nextCursor),
    );
    expect(await secondPage.json()).toMatchObject({ items: [{ id }], nextCursor: null });
    expect((await call(viewer.cookie, "GET", path + "/" + id + "/state")).status).toBe(200);
    expect((await call(viewer.cookie, "POST", path + "/" + id + "/restore")).status).toBe(403);
    expect((await call(editor.cookie, "DELETE", path + "/" + newest.id)).status).toBe(204);
    expect((await call(viewer.cookie, "PATCH", path + "/" + id, { name: "New" })).status).toBe(403);
    expect((await call(editor.cookie, "PATCH", path + "/" + id, { name: "Approved" })).status).toBe(
      204,
    );
    expect(await (await call(viewer.cookie, "GET", path)).json()).toMatchObject({
      items: [{ name: "Approved", description: "First pass" }],
    });
    expect(
      (await call(editor.cookie, "PATCH", path + "/" + id, { name: "Approved", description: null }))
        .status,
    ).toBe(204);
    expect(await (await call(viewer.cookie, "GET", path)).json()).toMatchObject({
      items: [{ description: null }],
    });
    expect((await call(viewer.cookie, "DELETE", path + "/" + id)).status).toBe(403);
    expect((await call(editor.cookie, "DELETE", path + "/" + id)).status).toBe(204);
    expect(await (await call(viewer.cookie, "GET", path)).json()).toMatchObject({ items: [] });
  });

  const restore = async (cookie: string, url: string) => {
    const requestId = randomUUID(),
      post = url + "?requestId=" + requestId;
    const res = await call(cookie, "POST", post);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ requestId });
    const read = async () =>
      (await (await call(cookie, "GET", url + "/" + requestId)).json()) as {
        status: string;
        safetyId: string;
      };
    await waitFor(async () => (await read()).status !== "pending", "restore result");
    const result = await read();
    expect(result.status).toBe("ok");
    expect((await call(cookie, "POST", post)).status).toBe(202);
    expect(await read()).toEqual(result);
    return result;
  };

  it("appends directly for a project without live documents and retains one recovery point", async () => {
    const { project, editor } = await setup();
    const path = "/projects/" + project.id + "/versions";
    const { id } = (await (
      await call(editor.cookie, "POST", path, { name: "Original" })
    ).json()) as { id: string };
    const edit = new Y.Doc();
    edit.getMap("meta").set("title", "Later");
    await db
      .insert(docUpdates)
      .values({ docId: project.rootDocId, update: Y.encodeStateAsUpdate(edit), actorKind: "user" });
    await restore(editor.cookie, path + "/" + id + "/restore");
    const state = await loadDocState(db, project.rootDocId);
    const current = new Y.Doc();
    applyStoredDoc(current, state!);
    expect(current.getMap("meta").has("title")).toBe(false);
    const list = (await (await call(editor.cookie, "GET", path)).json()) as { items: unknown[] };
    expect(list.items).toHaveLength(2);
  });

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
      COLLAB_FLUSH_TIMEOUT_MS: "1000",
      REDIS_KEY_PREFIX,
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

  describe("duplicate of a page being edited live", () => {
    let collab: ChildProcess;
    let collabUrl: string;
    const providers: HocuspocusProvider[] = [];

    beforeAll(async () => {
      const port = await freePort();
      // The real collab server, with a flush interval long enough that an edit is still buffered
      // when the duplicate is requested.
      collab = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
        cwd: resolve(root, "apps/collab"),
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_URL: testUrl,
          REDIS_URL: redisUrl,
          WEB_URL,
          SESSION_COOKIE_SECURE: "false",
          COLLAB_PORT: String(port),
          COLLAB_PERSIST_FLUSH_INTERVAL_MS: "60000",
          COLLAB_PERSIST_FLUSH_MAX_UPDATES: "1000",
          REDIS_KEY_PREFIX,
        },
        stdio: ["ignore", "ignore", "inherit"],
      });
      collabUrl = `ws://127.0.0.1:${port}`;
      await waitFor(
        () =>
          fetch(`http://127.0.0.1:${port}/health`).then(
            (res) => res.ok,
            () => false,
          ),
        "collab server start",
      );
    });

    afterAll(async () => {
      for (const provider of providers) provider.destroy();
      const exited = new Promise((done) => collab.once("exit", done));
      collab.kill("SIGTERM");
      await exited;
    });

    const openSource = async (cookie: string, docId: string) => {
      class CookieWebSocket extends WebSocket {
        constructor(address: string) {
          super(address, { headers: { cookie, origin: WEB_URL } });
        }
      }
      const doc = new Y.Doc();
      const provider = new HocuspocusProvider({
        websocketProvider: new HocuspocusProviderWebsocket({
          url: collabUrl,
          WebSocketPolyfill: CookieWebSocket,
        }),
        name: documentName(docId),
        document: doc,
      });
      providers.push(provider);
      provider.attach();
      await waitFor(() => provider.isSynced, "initial sync");
      return { doc, provider };
    };

    it("restores through the API and delivers the update to two connected project clients", async () => {
      const { editor, viewer, project } = await setup();
      const path = "/projects/" + project.id + "/versions";
      const writer = await openSource(editor.cookie, project.rootDocId);
      const reader = await openSource(viewer.cookie, project.rootDocId);
      const before = await call(editor.cookie, "POST", path, { name: "Review" });
      expect(before.status).toBe(201);
      const { id } = (await before.json()) as { id: string };
      writer.doc.getMap("meta").set("title", "New title");
      await waitFor(() => reader.doc.getMap("meta").get("title") === "New title", "live edit");
      const { safetyId } = await restore(editor.cookie, path + "/" + id + "/restore");
      await waitFor(
        () => [writer, reader].every((c) => !c.doc.getMap("meta").has("title")),
        "restored title",
      );
      const saved = await call(viewer.cookie, "GET", path + "/" + safetyId + "/state");
      const state = (await saved.json()) as { root: { state: string } };
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.from(state.root.state, "base64"));
      expect(doc.getMap("meta").get("title")).toBe("New title");
    });

    it("includes an edit made right before the duplicate", async () => {
      const { editor, project } = await setup();
      const sourceDocId = await createPage(editor.cookie, project.id);
      const lock = await call(
        editor.cookie,
        "POST",
        `/projects/${project.id}/locks/${sourceDocId}`,
      );
      expect(lock.status).toBe(200);
      const { doc, provider } = await openSource(editor.cookie, sourceDocId);
      expect(provider.authorizedScope).toBe("read-write");

      pageSourceDoc(doc).text("html").insert(0, '<h1 data-vid="a1b2c3d4">Live</h1>');
      await waitFor(() => !provider.hasUnsyncedChanges, "the server applying the edit");
      // Applied by the collab server but still in its write buffer, not in Postgres.
      expect((await readSource(sourceDocId)).html).toBe("");

      const res = await call(
        editor.cookie,
        "POST",
        `/projects/${project.id}/pages/${sourceDocId}/duplicate`,
      );
      expect(res.status).toBe(201);
      const copyId = ((await res.json()) as { sourceDocId: string }).sourceDocId;
      expect((await readSource(copyId)).html).toBe('<h1 data-vid="a1b2c3d4">Live</h1>');
    });

    it("copies the persisted state when collab does not hold the document", async () => {
      const { editor, project } = await setup();
      const sourceDocId = await createPage(editor.cookie, project.id);
      const res = await call(
        editor.cookie,
        "POST",
        `/projects/${project.id}/pages/${sourceDocId}/duplicate`,
      );
      expect(res.status).toBe(201);
    });
  });

  describe("when a holder of the page does not confirm the flush", () => {
    const subscriber = redis.duplicate();
    const HOLDER = randomUUID();
    const OTHER_HOLDER = randomUUID();
    let answer: ((requestId: string) => void) | undefined;

    beforeAll(async () => {
      // Plays a collab instance: registered as a holder, answering as `answer` says.
      subscriber.on("message", (channel: string, message: string) => {
        const request = channel === flushKeys.requests && parseDocFlushRequest(message);
        if (request) answer?.(request.requestId);
      });
      await subscriber.subscribe(flushKeys.requests);
    });

    afterAll(() => {
      subscriber.disconnect();
    });

    const reply = (requestId: string, instanceId: string, status: string) =>
      void redis.publish(flushKeys.replies, JSON.stringify({ requestId, instanceId, status }));

    type Holder = [instanceId: string, state: "alive" | "dead" | "released"];

    /**
     * Duplicates a fresh page indexed with `holders`: alive (entry and liveness key), dead (entry
     * left behind, liveness expired) or released (index member only, its entry expired).
     */
    const duplicate = async (holders: Holder[]) => {
      const { editor, project } = await setup();
      const sourceDocId = await createPage(editor.cookie, project.id);
      for (const [instanceId, state] of holders) {
        await redis.sadd(flushKeys.holders(sourceDocId), instanceId);
        if (state !== "released") {
          await redis.set(flushKeys.holder(sourceDocId, instanceId), "1", "PX", 60_000);
        }
        if (state === "alive") {
          await redis.set(flushKeys.instance(instanceId), "1", "PX", 60_000);
        }
      }
      const before = await db.select({ id: docs.id }).from(docs);
      const res = await call(
        editor.cookie,
        "POST",
        `/projects/${project.id}/pages/${sourceDocId}/duplicate`,
      );
      const after = await db.select({ id: docs.id }).from(docs);
      const remaining = await redis.smembers(flushKeys.holders(sourceDocId));
      return { res, created: after.length - before.length, remaining };
    };

    it("fails with a retryable 503 when a live holder does not answer (lost subscription)", async () => {
      answer = undefined;
      const started = Date.now();
      const { res, created } = await duplicate([[HOLDER, "alive"]]);
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("1");
      expect(await errorCode(res)).toBe("internal");
      expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
      expect(created).toBe(0);
    });

    it("fails with a retryable 503 when a holder reports a failed write", async () => {
      answer = (requestId) => reply(requestId, HOLDER, "failed");
      const { res, created } = await duplicate([[HOLDER, "alive"]]);
      expect(res.status).toBe(503);
      expect(created).toBe(0);
    });

    it("counts a reply delivered twice once", async () => {
      answer = (requestId) => {
        reply(requestId, HOLDER, "flushed");
        reply(requestId, HOLDER, "flushed");
      };
      const { res, created } = await duplicate([
        [HOLDER, "alive"],
        [OTHER_HOLDER, "alive"],
      ]);
      expect(res.status).toBe(503);
      expect(created).toBe(0);
    });

    it("fails with a retryable 503 when a holder's liveness expired but its entry remains", async () => {
      answer = (requestId) => reply(requestId, HOLDER, "flushed");
      const { res, created } = await duplicate([
        [HOLDER, "alive"],
        [randomUUID(), "dead"],
      ]);
      expect(res.status).toBe(503);
      expect(created).toBe(0);
    });

    it("duplicates once every live holder confirmed, dropping released index members", async () => {
      answer = (requestId) => reply(requestId, HOLDER, "flushed");
      const { res, created, remaining } = await duplicate([
        [HOLDER, "alive"],
        [randomUUID(), "released"],
      ]);
      expect(res.status).toBe(201);
      expect(created).toBe(1);
      expect(remaining).toEqual([HOLDER]);
    });
  });
});
