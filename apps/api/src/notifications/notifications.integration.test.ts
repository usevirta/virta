import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { createDb, notifications, users, type Db } from "@virta/schema/db";
import {
  NOTIFICATIONS_SOCKET_PATH,
  NOTIFICATIONS_UNAUTHENTICATED_CLOSE,
  NotificationPage,
  NotificationSocketMessage,
} from "@virta/schema/notifications";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import { NotificationsService } from "./notifications.service";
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
// Pub/sub channels are shared by every logical database: keep this run's messages private.
const REDIS_KEY_PREFIX = `test-${randomUUID()}:`;

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await delay(20);
  }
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

type Socket = { ws: WebSocket; messages: NotificationSocketMessage[]; closed: number | null };

describe("in-app notifications", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const sockets: WebSocket[] = [];
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let service: NotificationsService;

  const call = (cookie: string | undefined, method: string, path: string) =>
    fetch(`${base}${path}`, { method, headers: cookie ? { cookie, origin: WEB_URL } : {} });

  const signIn = async (name: string) => {
    const address = `user-${randomUUID()}@example.com`;
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.3`,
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
    return { cookie, id: profile.id };
  };

  /** Opens the notifications socket like the browser does; resolves once it is registered. */
  const connect = async (cookie: string | undefined, origin = WEB_URL): Promise<Socket> => {
    const ws = new WebSocket(`${base.replace(/^http/, "ws")}${NOTIFICATIONS_SOCKET_PATH}`, {
      headers: { origin, ...(cookie ? { cookie } : {}) },
    });
    sockets.push(ws);
    const socket: Socket = { ws, messages: [], closed: null };
    ws.on("message", (data: Buffer) => {
      socket.messages.push(NotificationSocketMessage.parse(JSON.parse(data.toString("utf8"))));
    });
    ws.on("close", (code) => {
      socket.closed = code;
    });
    await new Promise<void>((done, fail) => {
      ws.once("open", () => {
        done();
      });
      ws.once("error", fail);
    });
    return socket;
  };

  const ready = (socket: Socket) =>
    waitFor(() => socket.messages.some((m) => m.type === "ready"), "socket ready");

  const list = async (cookie: string, query = "") => {
    const res = await call(cookie, "GET", `/notifications${query}`);
    expect(res.status).toBe(200);
    return NotificationPage.parse(await res.json());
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
    service = app.get(NotificationsService);
  });

  afterAll(async () => {
    for (const ws of sockets) ws.terminate();
    await app.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("requires a session for the REST routes and the socket", async () => {
    expect((await call(undefined, "GET", "/notifications")).status).toBe(401);
    expect((await call(undefined, "POST", "/notifications/read-all")).status).toBe(401);
    expect((await call(undefined, "POST", `/notifications/${randomUUID()}/read`)).status).toBe(401);
    const anonymous = await connect(undefined);
    await waitFor(() => anonymous.closed !== null, "anonymous socket closed");
    expect(anonymous.closed).toBe(NOTIFICATIONS_UNAUTHENTICATED_CLOSE);
  });

  it("refuses a socket opened from another site with the user's cookie", async () => {
    const alice = await signIn("Alice");
    const hijack = await connect(alice.cookie, "https://evil.example");
    await waitFor(() => hijack.closed !== null, "cross-site socket closed");
    expect(hijack.closed).toBe(NOTIFICATIONS_UNAUTHENTICATED_CLOSE);
  });

  it("pushes to the recipient's connected clients only, and lists it for offline ones", async () => {
    const alice = await signIn("Alice");
    const bob = await signIn("Bob");
    const aliceTab = await connect(alice.cookie);
    const bobTab = await connect(bob.cookie);
    await ready(aliceTab);
    await ready(bobTab);
    const sent = await service.notify(alice.id, "test.ping", { n: 1 });
    await waitFor(() => aliceTab.messages.length > 1, "Alice's push");
    expect(aliceTab.messages.at(-1)).toEqual({ type: "notification", notification: sent });
    expect(sent).toMatchObject({ kind: "test.ping", payload: { n: 1 }, readAt: null });

    // Bob was connected the whole time and received nothing of Alice's.
    await delay(100);
    expect(bobTab.messages).toEqual([{ type: "ready" }]);

    // Offline: nobody is connected for Carol, the list has it.
    const carol = await signIn("Carol");
    const offline = await service.notify(carol.id, "test.offline", { hello: "world" });
    const page = await list(carol.cookie);
    expect(page.items).toEqual([offline]);
    expect(page.unread).toBe(1);
    expect((await list(bob.cookie)).items).toEqual([]);
  });

  it("marks one as read (read_at set), keeps others' notifications out of reach, marks all", async () => {
    const dana = await signIn("Dana");
    const eve = await signIn("Eve");
    const first = await service.notify(dana.id, "test.a", {});
    const second = await service.notify(dana.id, "test.b", {});
    const foreign = await service.notify(eve.id, "test.c", {});

    expect((await call(dana.cookie, "POST", `/notifications/${foreign.id}/read`)).status).toBe(404);
    const [untouched] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, foreign.id));
    expect(untouched?.readAt).toBeNull();

    const res = await call(dana.cookie, "POST", `/notifications/${first.id}/read`);
    expect(res.status).toBe(200);
    const [row] = await db.select().from(notifications).where(eq(notifications.id, first.id));
    expect(row?.readAt).toBeInstanceOf(Date);
    expect((await list(dana.cookie)).unread).toBe(1);

    const tab = await connect(dana.cookie);
    await ready(tab);
    const all = await call(dana.cookie, "POST", "/notifications/read-all");
    expect(await all.json()).toEqual({ updated: 1 });
    const [secondRow] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.id, second.id));
    expect(secondRow?.readAt).toBeInstanceOf(Date);
    expect((await list(dana.cookie)).unread).toBe(0);
    await waitFor(() => tab.messages.some((m) => m.type === "read"), "read event");
    expect(tab.messages).toContainEqual({ type: "read", ids: null });
  });

  it("pages newest first with a cursor", async () => {
    const frank = await signIn("Frank");
    const sent = [];
    for (let i = 0; i < 5; i++) sent.push(await service.notify(frank.id, "test.page", { i }));
    const first = await list(frank.cookie, "?limit=2");
    expect(first.items.map((n) => n.payload["i"])).toEqual([4, 3]);
    expect(first.nextCursor).not.toBeNull();
    const second = await list(
      frank.cookie,
      `?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
    );
    expect(second.items.map((n) => n.payload["i"])).toEqual([2, 1]);
    const last = await list(
      frank.cookie,
      `?limit=2&cursor=${encodeURIComponent(second.nextCursor ?? "")}`,
    );
    expect(last.items.map((n) => n.payload["i"])).toEqual([0]);
    expect(last.nextCursor).toBeNull();
    expect((await call(frank.cookie, "GET", "/notifications?cursor=nope")).status).toBe(400);
  });

  it("closes the socket when the session ends", async () => {
    const gina = await signIn("Gina");
    const tab = await connect(gina.cookie);
    await ready(tab);
    expect((await call(gina.cookie, "POST", "/auth/logout")).status).toBeLessThan(300);
    await waitFor(() => tab.closed !== null, "socket closed after logout");
    expect(tab.closed).toBe(NOTIFICATIONS_UNAUTHENTICATED_CLOSE);
  });
});
