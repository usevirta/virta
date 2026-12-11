import "reflect-metadata";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { Test } from "@nestjs/testing";
import { CollabAccessMessage, documentName, pageSourceDoc } from "@virta/schema";
import { auditLog, createDb, users, type Db } from "@virta/schema/db";
import {
  LOCK_FORCE_RELEASED,
  LOCK_REQUEST,
  LOCK_REQUEST_ACCEPTED,
  LOCK_REQUEST_DECLINED,
  NOTIFICATIONS_SOCKET_PATH,
  NotificationSocketMessage,
  type Notification,
} from "@virta/schema/notifications";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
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
const REDIS_KEY_PREFIX = `test-${randomUUID()}:`;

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

type User = { cookie: string; id: string; email: string };
type Inbox = { received: Notification[] };

describe("request control of a locked page", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const sockets: WebSocket[] = [];
  const providers: HocuspocusProvider[] = [];
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let collab: ChildProcess;
  let collabUrl: string;

  const call = (cookie: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        origin: WEB_URL,
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const signIn = async (name: string): Promise<User> => {
    const address = `user-${randomUUID()}@example.com`;
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.4`,
      },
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
    await db.update(users).set({ name }).where(eq(users.id, profile.id));
    return { cookie, id: profile.id, email: address };
  };

  /** Owner (admin) with two editors and a viewer, a project and a page Alice is editing. */
  const setup = async () => {
    const owner = await signIn("Olga Owner");
    const alice = await signIn("Alice Editor");
    const bob = await signIn("Bob Editor");
    const viewer = await signIn("Vera Viewer");
    const workspace = (await (
      await call(owner.cookie, "POST", "/workspaces", { name: "Studio" })
    ).json()) as { id: string };
    for (const [member, role] of [
      [alice, "editor"],
      [bob, "editor"],
      [viewer, "viewer"],
    ] as const) {
      const res = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/members`, {
        email: member.email,
        role,
      });
      expect(res.status).toBe(201);
    }
    const project = (await (
      await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, { name: "Landing" })
    ).json()) as { id: string };
    const page = await call(owner.cookie, "POST", `/projects/${project.id}/pages`);
    const { sourceDocId } = (await page.json()) as { sourceDocId: string };
    const path = `/projects/${project.id}/locks/${sourceDocId}`;
    const lock = await call(alice.cookie, "POST", path);
    expect(lock.status).toBe(200);
    const { token } = (await lock.json()) as { token: string };
    return { owner, alice, bob, viewer, workspaceId: workspace.id, sourceDocId, path, token };
  };

  /** The user's notifications socket, collecting what it receives once registered. */
  const inbox = async (user: User): Promise<Inbox> => {
    const ws = new WebSocket(`${base.replace(/^http/, "ws")}${NOTIFICATIONS_SOCKET_PATH}`, {
      headers: { origin: WEB_URL, cookie: user.cookie },
    });
    sockets.push(ws);
    const box: Inbox = { received: [] };
    let ready = false;
    ws.on("message", (data: Buffer) => {
      const message = NotificationSocketMessage.parse(JSON.parse(data.toString("utf8")));
      if (message.type === "ready") ready = true;
      if (message.type === "notification") box.received.push(message.notification);
    });
    await waitFor(() => ready, "notifications socket ready");
    return box;
  };

  const latest = (box: Inbox, kind: string) => box.received.filter((n) => n.kind === kind).at(-1);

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
    const access: { readOnly: boolean }[] = [];
    provider.on("stateless", ({ payload }: { payload: string }) => {
      // Other stateless messages (persistence status) share the channel.
      const message = CollabAccessMessage.safeParse(JSON.parse(payload));
      if (message.success) access.push(message.data);
    });
    providers.push(provider);
    provider.attach();
    await waitFor(() => provider.isSynced, "initial sync");
    return { doc, provider, access };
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
      WEB_URL,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      REDIS_KEY_PREFIX,
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CONFIG)
      .useValue(config)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttp(app, config);
    await app.listen(0, "127.0.0.1");
    base = (await app.getUrl()).replace("[::1]", "127.0.0.1");

    // The real collab server: write access follows the lock registry.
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
    for (const ws of sockets) ws.terminate();
    const exited = new Promise((done) => collab.once("exit", done));
    collab.kill("SIGTERM");
    await exited;
    await app.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("request → holder accepts → requester holds the lock and can write", async () => {
    const { alice, bob, sourceDocId, path, token } = await setup();
    const aliceInbox = await inbox(alice);
    const bobInbox = await inbox(bob);
    const aliceSource = await openSource(alice.cookie, sourceDocId);
    const bobSource = await openSource(bob.cookie, sourceDocId);
    expect(bobSource.provider.authorizedScope).toBe("readonly");

    const asked = await call(bob.cookie, "POST", `${path}/requests`, {
      message: "Need to fix the pay button",
      pageName: "Checkout",
    });
    expect(asked.status).toBe(200);
    expect(await asked.json()).toMatchObject({ holder: { actorId: alice.id } });
    await waitFor(() => latest(aliceInbox, LOCK_REQUEST) !== undefined, "Alice's request");
    const request = latest(aliceInbox, LOCK_REQUEST);
    expect(request?.payload).toMatchObject({
      objectId: sourceDocId,
      requesterId: bob.id,
      requesterName: "Bob Editor",
      pageName: "Checkout",
      projectName: "Landing",
      message: "Need to fix the pay button",
    });
    // Asking again while the request is pending does not notify twice.
    expect((await call(bob.cookie, "POST", `${path}/requests`, {})).status).toBe(200);
    await delay(150);
    expect(aliceInbox.received.filter((n) => n.kind === LOCK_REQUEST)).toHaveLength(1);
    // Nothing about it reaches the requester's own inbox.
    expect(bobInbox.received).toEqual([]);

    const accepted = await call(alice.cookie, "POST", `${path}/requests/${bob.id}/accept`);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ holder: { actorId: bob.id } });

    // Bob is told and Alice's request item now says it was granted.
    await waitFor(() => latest(bobInbox, LOCK_REQUEST_ACCEPTED) !== undefined, "Bob told");
    expect(latest(bobInbox, LOCK_REQUEST_ACCEPTED)?.payload).toMatchObject({
      holderName: "Alice Editor",
      pageName: "Checkout",
    });
    await waitFor(
      () => latest(aliceInbox, LOCK_REQUEST)?.payload["resolution"] === "accepted",
      "Alice's item resolved",
    );
    expect(latest(aliceInbox, LOCK_REQUEST)?.readAt).not.toBeNull();

    // Alice's grant is gone; Bob gets his token by acquiring (a renewal of the transferred lock).
    expect((await call(alice.cookie, "POST", `${path}/heartbeat`, { token })).status).toBe(423);
    const grant = await call(bob.cookie, "POST", path);
    expect(grant.status).toBe(200);
    const bobToken = ((await grant.json()) as { token: string }).token;
    expect((await call(bob.cookie, "POST", `${path}/heartbeat`, { token: bobToken })).status).toBe(
      200,
    );

    // Bob's open connection became writable without reconnecting; his edit reaches Alice.
    await waitFor(() => bobSource.access.at(-1)?.readOnly === false, "Bob's access switch");
    pageSourceDoc(bobSource.doc).text("html").insert(0, "<h1>Bob</h1>");
    await waitFor(() => !bobSource.provider.hasUnsyncedChanges, "the server applying Bob's edit");
    await waitFor(
      () => pageSourceDoc(aliceSource.doc).get("html").includes("<h1>Bob</h1>"),
      "Alice sees Bob's edit",
    );
  });

  it("declining keeps the lock and notifies the requester", async () => {
    const { alice, bob, path } = await setup();
    const aliceInbox = await inbox(alice);
    const bobInbox = await inbox(bob);
    expect((await call(bob.cookie, "POST", `${path}/requests`, {})).status).toBe(200);
    await waitFor(() => latest(aliceInbox, LOCK_REQUEST) !== undefined, "Alice's request");

    const declined = await call(alice.cookie, "POST", `${path}/requests/${bob.id}/decline`);
    expect(declined.status).toBe(200);
    await waitFor(() => latest(bobInbox, LOCK_REQUEST_DECLINED) !== undefined, "Bob told");
    expect(latest(bobInbox, LOCK_REQUEST_DECLINED)?.payload).toMatchObject({
      holderName: "Alice Editor",
    });
    await waitFor(
      () => latest(aliceInbox, LOCK_REQUEST)?.payload["resolution"] === "declined",
      "Alice's item resolved",
    );
    const holder = (await (await call(bob.cookie, "GET", path)).json()) as {
      holder: { actorId: string };
    };
    expect(holder.holder.actorId).toBe(alice.id);
    // The request is gone: answering it again finds nothing.
    expect((await call(alice.cookie, "POST", `${path}/requests/${bob.id}/accept`)).status).toBe(
      404,
    );
  });

  it("lets only editors ask and only the current holder answer", async () => {
    const { owner, alice, bob, viewer, path } = await setup();
    expect((await call(undefined, "POST", `${path}/requests`, {})).status).toBe(401);
    expect((await call(viewer.cookie, "POST", `${path}/requests`, {})).status).toBe(403);
    expect((await call(alice.cookie, "POST", `${path}/requests`, {})).status).toBe(409);
    expect((await call(bob.cookie, "POST", `${path}/requests`, {})).status).toBe(200);

    // Someone who does not hold the lock cannot hand it over, not even an admin.
    for (const other of [owner, bob, viewer]) {
      expect((await call(other.cookie, "POST", `${path}/requests/${bob.id}/accept`)).status).toBe(
        403,
      );
      expect((await call(other.cookie, "POST", `${path}/requests/${bob.id}/decline`)).status).toBe(
        403,
      );
    }

    // Withdrawn: the holder can no longer accept it.
    const cancelled = await call(bob.cookie, "DELETE", `${path}/requests`);
    expect(await cancelled.json()).toEqual({ cancelled: true });
    expect((await call(alice.cookie, "POST", `${path}/requests/${bob.id}/accept`)).status).toBe(
      404,
    );
  });

  it("binds a request to the holder it was sent to and reaches the next holder when asked again", async () => {
    const { owner, alice, bob, path, token } = await setup();
    const aliceInbox = await inbox(alice);
    const ownerInbox = await inbox(owner);
    expect((await call(bob.cookie, "POST", `${path}/requests`, {})).status).toBe(200);
    await waitFor(() => latest(aliceInbox, LOCK_REQUEST) !== undefined, "Alice's request");

    // Alice let go: her pending answer is stale (409, not 403).
    const released = await call(alice.cookie, "DELETE", path, { token });
    expect(await released.json()).toEqual({ released: true });
    expect((await call(alice.cookie, "POST", `${path}/requests/${bob.id}/accept`)).status).toBe(
      409,
    );
    // Olga now holds it: Bob's request was not sent to her, so she cannot answer it.
    expect((await call(owner.cookie, "POST", path)).status).toBe(200);
    expect((await call(owner.cookie, "POST", `${path}/requests/${bob.id}/accept`)).status).toBe(
      409,
    );
    expect((await call(owner.cookie, "POST", `${path}/requests/${bob.id}/decline`)).status).toBe(
      409,
    );

    // Asking again replaces the stale request and notifies the new holder.
    const again = await call(bob.cookie, "POST", `${path}/requests`, {});
    expect(await again.json()).toMatchObject({ holder: { actorId: owner.id } });
    await waitFor(() => latest(ownerInbox, LOCK_REQUEST) !== undefined, "Olga's request");
    expect(latest(ownerInbox, LOCK_REQUEST)?.payload).toMatchObject({ requesterId: bob.id });
    await waitFor(
      () => latest(aliceInbox, LOCK_REQUEST)?.payload["resolution"] === "cancelled",
      "Alice's stale item resolved",
    );
    const accepted = await call(owner.cookie, "POST", `${path}/requests/${bob.id}/accept`);
    expect(await accepted.json()).toMatchObject({ holder: { actorId: bob.id } });
  });

  it("lets exactly one of a withdrawal and an acceptance win", async () => {
    const { alice, bob, path } = await setup();
    expect((await call(bob.cookie, "POST", `${path}/requests`, {})).status).toBe(200);
    const [cancel, accept] = await Promise.all([
      call(bob.cookie, "DELETE", `${path}/requests`),
      call(alice.cookie, "POST", `${path}/requests/${bob.id}/accept`),
    ]);
    const { cancelled } = (await cancel.json()) as { cancelled: boolean };
    const holder = (await (await call(bob.cookie, "GET", path)).json()) as {
      holder: { actorId: string };
    };
    if (accept.status === 200) {
      expect(cancelled).toBe(false);
      expect(holder.holder.actorId).toBe(bob.id);
    } else {
      expect([404, 409]).toContain(accept.status);
      expect(cancelled).toBe(true);
      expect(holder.holder.actorId).toBe(alice.id);
    }
  });

  it("tells the holder when an admin force releases, with an audit entry; non-admins cannot", async () => {
    const { owner, alice, bob, workspaceId, sourceDocId, path } = await setup();
    const aliceInbox = await inbox(alice);
    expect((await call(bob.cookie, "POST", `${path}/force-release`)).status).toBe(403);
    expect((await call(owner.cookie, "POST", `${path}/force-release`)).status).toBe(200);
    await waitFor(() => latest(aliceInbox, LOCK_FORCE_RELEASED) !== undefined, "Alice told");
    expect(latest(aliceInbox, LOCK_FORCE_RELEASED)?.payload).toMatchObject({
      objectId: sourceDocId,
      byName: "Olga Owner",
    });
    const entries = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "lock.force_release")));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorId: owner.id, target: sourceDocId });
  });
});
