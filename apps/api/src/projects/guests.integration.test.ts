import "reflect-metadata";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { Test } from "@nestjs/testing";
import { CollabAccessMessage, can, documentName, type ProjectRole } from "@virta/schema";
import {
  ACCESS_EVENTS_CHANNEL,
  subscribeAccessEvents,
  type AccessChangedEvent,
} from "@virta/schema/access-events";
import { auditLog, createDb, projectMembersOverride, type Db } from "@virta/schema/db";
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

describe("project guests", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let config: Config;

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
  type Guest = { userId: string; email: string; permission: string };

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

  const invite = async (cookie: string, projectId: string, address: string, permission: string) =>
    call(cookie, "POST", `/projects/${projectId}/guests`, { email: address, permission });

  /** Invites an account that already exists and returns it signed in. */
  const inviteSignedIn = async (cookie: string, projectId: string, permission: string) => {
    const guest = await signIn();
    expect((await invite(cookie, projectId, guest.email, permission)).status).toBe(201);
    return guest;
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

  it("requires authentication", async () => {
    const id = randomUUID();
    expect((await call(undefined, "GET", `/projects/${id}/guests`)).status).toBe(401);
    expect(
      (
        await call(undefined, "POST", `/projects/${id}/guests`, {
          email: "a@b.co",
          permission: "view",
        })
      ).status,
    ).toBe(401);
  });

  it("invites a new person by email with a localized link that opens the project", async () => {
    const { owner, workspace, p } = await setup();
    const address = email();
    const res = await invite(owner.cookie, p.id, address, "comment");
    expect(res.status).toBe(201);
    const guest = (await res.json()) as Guest;
    expect(guest).toMatchObject({ email: address, permission: "comment" });

    const mail = await readMail(address);
    expect(mail.Subject).toMatch(/ shared Shared with you on Virta$/);
    expect(mail.Text).toContain("view it and leave comments");
    const { cookie, location } = await verifyLink(LINK.exec(mail.Text)?.[1] ?? "");
    expect(location).toBe(`${WEB_URL}/p/${p.id}`);
    const opened = await call(cookie, "GET", `/projects/${p.id}`);
    expect(((await opened.json()) as Project).role).toBe("guest-comment");

    const [row] = await auditRows(workspace.id, "permission.guest_invite");
    expect(row).toMatchObject({ actorId: owner.id, target: guest.userId });
    expect(row?.meta).toMatchObject({ projectId: p.id, permission: "comment", pendingUser: true });

    // An existing account gets the email in its own language.
    const italian = await signIn(email(), "it");
    expect((await invite(owner.cookie, p.id, italian.email, "view")).status).toBe(201);
    await waitFor(
      async () => (await readMail(italian.email)).Subject.includes("ha condiviso"),
      "the Italian invitation",
    );
  });

  it("lets only admins and editors with full access manage guests", async () => {
    const { owner, editor, viewer, p } = await setup();
    const denied = await invite(viewer.cookie, p.id, email(), "view");
    expect(denied.status).toBe(403);
    expect(await errorCode(denied)).toBe("forbidden");
    expect((await invite(editor.cookie, p.id, email(), "edit")).status).toBe(201);

    const outsider = await signIn();
    expect((await invite(outsider.cookie, p.id, email(), "view")).status).toBe(403);
    expect((await call(outsider.cookie, "GET", `/projects/${p.id}/guests`)).status).toBe(403);

    const guestEdit = await inviteSignedIn(owner.cookie, p.id, "edit");
    expect((await invite(guestEdit.cookie, p.id, email(), "view")).status).toBe(403);
    expect((await call(guestEdit.cookie, "GET", `/projects/${p.id}/guests`)).status).toBe(403);

    // An editor restricted to viewer on the project cannot share it.
    await db
      .insert(projectMembersOverride)
      .values({ projectId: p.id, userId: editor.id, role: "viewer" });
    expect((await invite(editor.cookie, p.id, email(), "view")).status).toBe(403);
    const target = (
      (await (await call(owner.cookie, "GET", `/projects/${p.id}/guests`)).json()) as Guest[]
    )[0];
    expect(
      (
        await call(editor.cookie, "PATCH", `/projects/${p.id}/guests/${target?.userId}`, {
          permission: "view",
        })
      ).status,
    ).toBe(403);
    expect(
      (await call(editor.cookie, "DELETE", `/projects/${p.id}/guests/${target?.userId}`)).status,
    ).toBe(403);
    // Workspace members (viewers included) can see who the guests are.
    expect((await call(viewer.cookie, "GET", `/projects/${p.id}/guests`)).status).toBe(200);
  });

  it("rejects members, duplicates and invalid input", async () => {
    const { owner, editor, p } = await setup();
    const member = await invite(owner.cookie, p.id, editor.email, "edit");
    expect(member.status).toBe(409);
    expect(await errorCode(member)).toBe("conflict");
    const address = email();
    expect((await invite(owner.cookie, p.id, address, "view")).status).toBe(201);
    expect((await invite(owner.cookie, p.id, address.toUpperCase(), "edit")).status).toBe(409);
    expect((await invite(owner.cookie, p.id, "not-an-email", "view")).status).toBe(400);
    expect((await invite(owner.cookie, p.id, email(), "admin")).status).toBe(400);
    expect(
      (await call(owner.cookie, "DELETE", `/projects/${p.id}/guests/${randomUUID()}`)).status,
    ).toBe(404);
  });

  it("shows a guest the project but not other projects or members", async () => {
    const { owner, workspace, p, q } = await setup();
    const guest = await inviteSignedIn(owner.cookie, p.id, "view");

    const projects = (await (
      await call(guest.cookie, "GET", `/workspaces/${workspace.id}/projects`)
    ).json()) as Project[];
    expect(projects.map((project) => [project.id, project.role])).toEqual([[p.id, "guest-view"]]);
    expect((await call(guest.cookie, "GET", `/projects/${q.id}`)).status).toBe(403);
    expect((await call(guest.cookie, "GET", `/workspaces/${workspace.id}/members`)).status).toBe(
      403,
    );
    expect(await (await call(guest.cookie, "GET", "/workspaces")).json()).toEqual([]);
  });

  it("keeps guest-view from commenting, exporting and editing", async () => {
    const { owner, p } = await setup();
    const guest = await inviteSignedIn(owner.cookie, p.id, "view");
    const { role } = (await (
      await call(guest.cookie, "GET", `/projects/${p.id}`)
    ).json()) as Project;
    expect(role).toBe("guest-view");
    // Comment and export endpoints authorize with these permissions of the resolved role.
    expect(can(role, "view")).toBe(true);
    expect(can(role, "comment")).toBe(false);
    expect(can(role, "export")).toBe(false);
    expect((await call(guest.cookie, "POST", `/projects/${p.id}/pages`)).status).toBe(403);
  });

  it("lets guest-edit edit pages but not connect Git, create tokens or manage the project", async () => {
    const { owner, workspace, p } = await setup();
    const guest = await inviteSignedIn(owner.cookie, p.id, "edit");
    const { role } = (await (
      await call(guest.cookie, "GET", `/projects/${p.id}`)
    ).json()) as Project;
    expect(role).toBe("guest-edit");
    expect(can(role, "editProject")).toBe(true);
    expect(can(role, "comment")).toBe(true);
    expect(can(role, "export")).toBe(true);
    expect(can(role, "connectGitAndTokens")).toBe(false);

    const page = await call(guest.cookie, "POST", `/projects/${p.id}/pages`);
    expect(page.status).toBe(201);
    const { sourceDocId } = (await page.json()) as { sourceDocId: string };
    expect(
      (await call(guest.cookie, "POST", `/projects/${p.id}/locks/${sourceDocId}`)).status,
    ).toBe(200);
    expect((await call(guest.cookie, "PATCH", `/projects/${p.id}`, { name: "X" })).status).toBe(
      403,
    );
    expect(
      (await call(guest.cookie, "POST", `/workspaces/${workspace.id}/projects`, { name: "X" }))
        .status,
    ).toBe(403);
  });

  it("changes and removes a guest, audited, re-authorizing their connections", async () => {
    const { owner, workspace, p } = await setup();
    const guest = await inviteSignedIn(owner.cookie, p.id, "comment");
    const events: AccessChangedEvent[] = [];
    const subscriber = redis.duplicate();
    const unsubscribe = await subscribeAccessEvents(
      subscriber,
      (event) => {
        if (event.projectId === p.id) events.push(event);
      },
      ACCESS_EVENTS_CHANNEL,
    );

    const changed = await call(owner.cookie, "PATCH", `/projects/${p.id}/guests/${guest.id}`, {
      permission: "edit",
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ userId: guest.id, permission: "edit" });
    // Setting the same permission again changes nothing.
    await call(owner.cookie, "PATCH", `/projects/${p.id}/guests/${guest.id}`, {
      permission: "edit",
    });
    expect(
      ((await (await call(guest.cookie, "GET", `/projects/${p.id}`)).json()) as Project).role,
    ).toBe("guest-edit");

    expect(
      (await call(owner.cookie, "DELETE", `/projects/${p.id}/guests/${guest.id}`)).status,
    ).toBe(204);
    expect((await call(guest.cookie, "GET", `/projects/${p.id}`)).status).toBe(403);
    expect(await (await call(owner.cookie, "GET", `/projects/${p.id}/guests`)).json()).toEqual([]);

    const [change] = await auditRows(workspace.id, "permission.guest_change");
    expect(change?.meta).toMatchObject({ projectId: p.id, from: "comment", to: "edit" });
    expect(await auditRows(workspace.id, "permission.guest_change")).toHaveLength(1);
    const [revoke] = await auditRows(workspace.id, "permission.guest_revoke");
    expect(revoke).toMatchObject({ actorId: owner.id, target: guest.id });

    await waitFor(() => events.length >= 2, "the access events");
    await unsubscribe();
    subscriber.disconnect();
    expect(events).toEqual([
      { projectId: p.id, userId: guest.id },
      { projectId: p.id, userId: guest.id },
    ]);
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

    it("turns a guest read-only when downgraded and cuts them off when removed", async () => {
      const { owner, p } = await setup();
      const guest = await inviteSignedIn(owner.cookie, p.id, "edit");
      const client = await open(guest.cookie, p.rootDocId);
      expect(client.provider.authorizedScope).toBe("read-write");

      await call(owner.cookie, "PATCH", `/projects/${p.id}/guests/${guest.id}`, {
        permission: "view",
      });
      await waitFor(() => client.access.length > 0, "the access message");
      expect(client.access).toEqual([{ type: "access", readOnly: true }]);

      await call(owner.cookie, "DELETE", `/projects/${p.id}/guests/${guest.id}`);
      await waitFor(() => client.denied.length > 0, "the guest's access is revoked");
      expect(client.denied).toEqual(["forbidden"]);
    });
  });
});
