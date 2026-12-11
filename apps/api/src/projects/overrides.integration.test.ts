import "reflect-metadata";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { Test } from "@nestjs/testing";
import { CollabAccessMessage, documentName, type ProjectRole } from "@virta/schema";
import {
  ACCESS_EVENTS_CHANNEL,
  subscribeAccessEvents,
  type AccessChangedEvent,
} from "@virta/schema/access-events";
import { auditLog, createDb, type Db } from "@virta/schema/db";
import { and, asc, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";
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
const WEB_URL = "http://localhost:5180";
const REDIS_KEY_PREFIX = `test-${randomUUID()}:`;

type MailpitMessage = { Subject: string; Text: string };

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

const LINK = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+)/;

describe("project member overrides", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let config: Config;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.4`;

  const call = (cookie: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** Emailed links point at API_URL; the test server listens on an ephemeral port instead. */
  const verifyLink = async (link: string) => {
    const url = new URL(link);
    const res = await fetch(`${base}${url.pathname}${url.search}`, { redirect: "manual" });
    const header = res.headers.getSetCookie().find((c) => c.startsWith("virta_session="));
    if (!header) throw new Error("No session cookie");
    return { cookie: header.split(";")[0] ?? "", location: res.headers.get("location") };
  };

  const signIn = async (address = email(), locale?: string) => {
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip() },
      body: JSON.stringify(locale ? { email: address, locale } : { email: address }),
    });
    expect(res.status).toBe(202);
    const { cookie } = await verifyLink(LINK.exec((await readMail(address)).Text)?.[1] ?? "");
    const profile = (await (await call(cookie, "GET", "/auth/me")).json()) as { id: string };
    return { cookie, id: profile.id, email: address };
  };

  const errorCode = async (res: Response) =>
    ((await res.json()) as { error: { code: string } }).error.code;

  const auditRows = (workspaceId: string, action: string) =>
    db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, action)))
      .orderBy(asc(auditLog.id));

  type Project = { id: string; rootDocId: string; role: ProjectRole };

  /** Owner (admin) with an editor and a viewer, and two projects: P (shared) and Q. */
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
    const create = async (name: string) => {
      const res = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
        name,
      });
      expect(res.status).toBe(201);
      return (await res.json()) as Project;
    };
    return {
      owner,
      editor,
      viewer,
      workspace,
      p: await create("Shared"),
      q: await create("Other"),
    };
  };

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
      WEB_URL,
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

  const restrict = (cookie: string, projectId: string, userId: string, role: string) =>
    call(cookie, "PUT", `/projects/${projectId}/overrides/${userId}`, { role });

  const roleOn = async (cookie: string, projectId: string) =>
    ((await (await call(cookie, "GET", `/projects/${projectId}`)).json()) as Project).role;

  it("requires authentication", async () => {
    const id = randomUUID();
    expect((await call(undefined, "GET", `/projects/${id}/overrides`)).status).toBe(401);
    expect((await restrict("", id, randomUUID(), "viewer")).status).toBe(401);
  });

  it("lets an admin restrict a member on one project only, audited", async () => {
    const { owner, editor, viewer, workspace, p, q } = await setup();
    const events: AccessChangedEvent[] = [];
    const subscriber = redis.duplicate();
    const unsubscribe = await subscribeAccessEvents(
      subscriber,
      (event) => {
        if (event.projectId === p.id) events.push(event);
      },
      ACCESS_EVENTS_CHANNEL,
    );

    const res = await restrict(owner.cookie, p.id, editor.id, "viewer");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ userId: editor.id, role: "viewer" });
    // The same restriction again changes nothing.
    expect((await restrict(owner.cookie, p.id, editor.id, "viewer")).status).toBe(200);
    expect(await roleOn(editor.cookie, p.id)).toBe("viewer");
    expect(await roleOn(editor.cookie, q.id)).toBe("editor");
    expect(await (await call(viewer.cookie, "GET", `/projects/${p.id}/overrides`)).json()).toEqual([
      { userId: editor.id, role: "viewer" },
    ]);

    // An admin can restrict another admin too.
    const second = await signIn();
    await call(owner.cookie, "POST", `/workspaces/${workspace.id}/members`, {
      email: second.email,
      role: "admin",
    });
    expect((await restrict(owner.cookie, p.id, second.id, "editor")).status).toBe(200);
    expect(await roleOn(second.cookie, p.id)).toBe("editor");

    expect(
      (await call(owner.cookie, "DELETE", `/projects/${p.id}/overrides/${editor.id}`)).status,
    ).toBe(204);
    expect(
      (await call(owner.cookie, "DELETE", `/projects/${p.id}/overrides/${editor.id}`)).status,
    ).toBe(204);
    expect(await roleOn(editor.cookie, p.id)).toBe("editor");

    const set = await auditRows(workspace.id, "permission.project_override_set");
    expect(set).toHaveLength(2);
    expect(set[0]).toMatchObject({ actorId: owner.id, target: editor.id });
    expect(set[0]?.meta).toMatchObject({
      projectId: p.id,
      workspaceRole: "editor",
      from: null,
      to: "viewer",
    });
    const cleared = await auditRows(workspace.id, "permission.project_override_clear");
    expect(cleared).toHaveLength(1);
    expect(cleared[0]?.meta).toMatchObject({ projectId: p.id, role: "viewer" });

    await waitFor(() => events.length >= 3, "the access events");
    await unsubscribe();
    subscriber.disconnect();
    expect(events).toEqual([
      { projectId: p.id, userId: editor.id },
      { projectId: p.id, userId: second.id },
      { projectId: p.id, userId: editor.id },
    ]);
  });

  it("rejects raising a role with a validation error that hints at guests", async () => {
    const { owner, editor, viewer, p } = await setup();
    for (const [target, role] of [
      [viewer, "editor"],
      [viewer, "viewer"],
      [editor, "editor"],
    ] as const) {
      const res = await restrict(owner.cookie, p.id, target.id, role);
      expect(res.status).toBe(400);
      const body = (await res.json()) as {
        error: { code: string; details: { issues: { path: string[]; code: string }[] } };
      };
      expect(body.error.code).toBe("validation");
      expect(body.error.details.issues).toEqual([
        expect.objectContaining({ path: ["role"], code: "override_not_lower" }),
      ]);
    }
    expect((await restrict(owner.cookie, p.id, editor.id, "admin")).status).toBe(400);
  });

  it("lets only workspace admins set restrictions, and only on members", async () => {
    const { owner, editor, viewer, p } = await setup();
    for (const actor of [editor, viewer]) {
      const res = await restrict(actor.cookie, p.id, viewer.id, "viewer");
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe("forbidden");
      expect(
        (await call(actor.cookie, "DELETE", `/projects/${p.id}/overrides/${editor.id}`)).status,
      ).toBe(403);
    }
    const outsider = await signIn();
    expect((await restrict(outsider.cookie, p.id, editor.id, "viewer")).status).toBe(403);
    expect((await call(outsider.cookie, "GET", `/projects/${p.id}/overrides`)).status).toBe(403);

    const guest = await signIn();
    expect(
      (
        await call(owner.cookie, "POST", `/projects/${p.id}/guests`, {
          email: guest.email,
          permission: "edit",
        })
      ).status,
    ).toBe(201);
    expect((await restrict(guest.cookie, p.id, editor.id, "viewer")).status).toBe(403);
    expect((await call(guest.cookie, "GET", `/projects/${p.id}/overrides`)).status).toBe(403);
    // Overrides apply to members only: a guest is not one.
    const notMember = await restrict(owner.cookie, p.id, guest.id, "viewer");
    expect(notMember.status).toBe(404);
    expect((await restrict(owner.cookie, p.id, randomUUID(), "viewer")).status).toBe(404);
  });
  describe("live collab connections", () => {
    let collab: ChildProcess;
    let collabUrl: string;
    const providers: HocuspocusProvider[] = [];

    beforeAll(async () => {
      const port = await freePort();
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

    const open = async (cookie: string, docId: string) => {
      class CookieWebSocket extends WebSocket {
        constructor(address: string) {
          super(address, { headers: { cookie, origin: WEB_URL } });
        }
      }
      const provider = new HocuspocusProvider({
        websocketProvider: new HocuspocusProviderWebsocket({
          url: collabUrl,
          WebSocketPolyfill: CookieWebSocket,
        }),
        name: documentName(docId),
        document: new Y.Doc(),
      });
      providers.push(provider);
      const client = { provider, access: [] as CollabAccessMessage[], denied: [] as string[] };
      provider.on("stateless", ({ payload }: { payload: string }) => {
        // Other stateless messages (persistence status) share the channel.
        const message = CollabAccessMessage.safeParse(JSON.parse(payload));
        if (message.success) client.access.push(message.data);
      });
      provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
        client.denied.push(reason);
      });
      provider.attach();
      await waitFor(() => provider.isSynced, "initial sync");
      return client;
    };

    it("gives an editor restricted to viewer on P read-only connections on P only", async () => {
      const { owner, editor, p, q } = await setup();
      const onP = await open(editor.cookie, p.rootDocId);
      const onQ = await open(editor.cookie, q.rootDocId);
      expect(onP.provider.authorizedScope).toBe("read-write");

      expect((await restrict(owner.cookie, p.id, editor.id, "viewer")).status).toBe(200);
      await waitFor(() => onP.access.length > 0, "the access message on P");
      expect(onP.access).toEqual([{ type: "access", readOnly: true }]);

      // A connection opened after the restriction is read-only from the start; Q stays writable.
      const later = await open(editor.cookie, p.rootDocId);
      expect(later.provider.authorizedScope).toBe("readonly");
      const laterQ = await open(editor.cookie, q.rootDocId);
      expect(laterQ.provider.authorizedScope).toBe("read-write");
      expect(onQ.access).toEqual([]);
      expect(onQ.denied).toEqual([]);

      await call(owner.cookie, "DELETE", `/projects/${p.id}/overrides/${editor.id}`);
      await waitFor(() => onP.access.length > 1, "the restriction lifted");
      expect(onP.access.at(-1)).toEqual({ type: "access", readOnly: false });
    });
  });
});
