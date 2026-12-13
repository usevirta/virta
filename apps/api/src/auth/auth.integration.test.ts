import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { createDb, users, type Db } from "@virta/schema/db";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
// A dedicated logical database keeps rate-limit counters and sessions isolated from development.
const redisUrl = (() => {
  const url = new URL(process.env["REDIS_URL"] ?? "");
  url.pathname = "/14";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;
const LINK_TTL_SECONDS = 2;

type MailpitMessage = { Subject: string; Text: string; HTML: string };
type ErrorJson = { error: { code: string; details?: unknown } };

/** Waits for the newest message sent to `to` and returns it. */
async function readMail(to: string, count = 1): Promise<MailpitMessage> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const query = new URLSearchParams({ query: `to:"${to}"` });
    const res = await fetch(`${mailApi}/search?${query.toString()}`);
    const body = (await res.json()) as { messages: { ID: string }[] };
    const newest = body.messages[0];
    if (newest && body.messages.length >= count) {
      return (await (await fetch(`${mailApi}/message/${newest.ID}`)).json()) as MailpitMessage;
    }
    await delay(100);
  }
  throw new Error(`No email for ${to}`);
}

function tokenFrom(mail: MailpitMessage, config: Config): string {
  const match = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=([\w-]+))/.exec(mail.Text);
  if (!match?.[1] || !match[2]) throw new Error("No link in email");
  expect(match[1].startsWith(`${config.API_URL}/auth/magic-link/verify?token=`)).toBe(true);
  expect(mail.HTML).toContain(match[1]);
  return match[2];
}

describe("auth: magic link and sessions", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let config: Config;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.1`;

  const requestLink = (body: unknown, from = ip(), headers: Record<string, string> = {}) =>
    fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": from, ...headers },
      body: JSON.stringify(body),
    });

  const verify = (token: string, cookie?: string) =>
    fetch(`${base}/auth/magic-link/verify?token=${token}`, {
      redirect: "manual",
      headers: cookie ? { cookie } : {},
    });

  const me = (cookie?: string) => fetch(`${base}/auth/me`, { headers: cookie ? { cookie } : {} });

  const sessionCookie = (res: Response): string => {
    const header = res.headers.getSetCookie().find((c) => c.startsWith("virta_session="));
    if (!header) throw new Error("No session cookie");
    return header.split(";")[0] ?? "";
  };

  /** Full sign-in: request, read the email, verify; returns the session cookie pair. */
  const signIn = async (address: string, locale?: string, cookie?: string) => {
    expect(
      (await requestLink(locale ? { email: address, locale } : { email: address })).status,
    ).toBe(202);
    const res = await verify(tokenFrom(await readMail(address), config), cookie);
    expect(res.status).toBe(303);
    return sessionCookie(res);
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
      MAGIC_LINK_TTL_SECONDS: String(LINK_TTL_SECONDS),
      MAGIC_LINK_EMAIL_LIMIT: "3",
      MAGIC_LINK_IP_LIMIT: "4",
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

  it("signs in a new user through the emailed link and returns them from /auth/me", async () => {
    const address = email();
    const res = await requestLink({ email: address });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");

    const mail = await readMail(address);
    expect(mail.Subject).toBe("Your sign-in link for Virta");
    const verified = await verify(tokenFrom(mail, config));
    expect(verified.status).toBe(303);
    expect(verified.headers.get("location")).toBe(new URL("/", config.WEB_URL).toString());
    expect(verified.headers.get("cache-control")).toBe("no-store");
    const setCookie = verified.headers.getSetCookie().join("\n");
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Path=\//);

    const profile = await me(sessionCookie(verified));
    expect(profile.status).toBe(200);
    expect(await profile.json()).toMatchObject({
      email: address,
      name: address.split("@")[0],
      locale: null,
    });
  });

  it("sends the email in Italian for locale=it and stores the locale on the new user", async () => {
    const address = email();
    expect((await requestLink({ email: address, locale: "it" })).status).toBe(202);
    const mail = await readMail(address);
    expect(mail.Subject).toBe("Il tuo link di accesso a Virta");
    expect(mail.Text).toContain("Accedi a Virta");
    const res = await me(sessionCookie(await verify(tokenFrom(mail, config))));
    expect(await res.json()).toMatchObject({ email: address, locale: "it" });
  });

  it("reuses an existing account regardless of email case", async () => {
    const address = email();
    await signIn(address);
    const cookie = await signIn(address.toUpperCase());
    expect(await (await me(cookie)).json()).toMatchObject({ email: address });
    expect(await db.select().from(users).where(eq(users.email, address))).toHaveLength(1);
  });

  it("answers identically for known and unknown emails", async () => {
    const known = email();
    await signIn(known);
    const a = await requestLink({ email: known });
    const b = await requestLink({ email: email() });
    expect([a.status, await a.text()]).toEqual([b.status, await b.text()]);
  });

  function expectInvalidLink(res: Response) {
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      new URL("/login?authError=magic_link_invalid", config.WEB_URL).toString(),
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.has("set-cookie")).toBe(false);
  }

  it("redirects a used link to login", async () => {
    const address = email();
    await requestLink({ email: address });
    const token = tokenFrom(await readMail(address), config);
    sessionCookie(await verify(token));
    expectInvalidLink(await verify(token));
  });

  it("redirects an expired link to login", async () => {
    const address = email();
    await requestLink({ email: address });
    const token = tokenFrom(await readMail(address), config);
    await delay(LINK_TTL_SECONDS * 1000 + 500);
    expectInvalidLink(await verify(token));
  });

  it("redirects unknown and missing tokens to login", async () => {
    expectInvalidLink(await verify("x".repeat(43)));
    expectInvalidLink(await fetch(`${base}/auth/magic-link/verify`, { redirect: "manual" }));
  });

  it("rejects missing or unknown sessions", async () => {
    expect((await me()).status).toBe(401);
    expect((await me("virta_session=forged")).status).toBe(401);
  });

  it("invalidates the session server-side on logout", async () => {
    const cookie = await signIn(email());
    expect((await me(cookie)).status).toBe(200);
    const keysBefore = await redis.keys("session:*");

    const res = await fetch(`${base}/auth/logout`, { method: "POST", headers: { cookie } });
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().join("\n")).toMatch(
      /virta_session=;.*Expires=Thu, 01 Jan 1970/,
    );
    expect(await redis.keys("session:*")).toHaveLength(keysBefore.length - 1);
    // Replaying the old cookie no longer works.
    expect((await me(cookie)).status).toBe(401);
  });

  it("rotates the session id on login and drops the previous session", async () => {
    const address = email();
    const first = await signIn(address);
    const second = await signIn(address, undefined, first);
    expect(second).not.toBe(first);
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
  });

  it("rate-limits link requests per email", async () => {
    const address = email();
    for (let i = 0; i < 3; i++) expect((await requestLink({ email: address })).status).toBe(202);
    const res = await requestLink({ email: address.toUpperCase() });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await res.json()) as ErrorJson;
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.details).toMatchObject({ retryAfterSeconds: expect.any(Number) as number });
  });

  it("rate-limits link requests per IP", async () => {
    const from = ip();
    for (let i = 0; i < 4; i++)
      expect((await requestLink({ email: email() }, from)).status).toBe(202);
    const res = await requestLink({ email: email() }, from);
    expect(res.status).toBe(429);
    expect(((await res.json()) as ErrorJson).error.code).toBe("rate_limited");
  });

  it("validates the request body", async () => {
    for (const body of [{}, { email: "nope" }, { email: email(), locale: "fr" }]) {
      const res = await requestLink(body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as ErrorJson).error.code).toBe("validation");
    }
  });

  it("refuses state-changing requests from a foreign origin", async () => {
    const res = await requestLink({ email: email() }, ip(), { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as ErrorJson).error.code).toBe("forbidden");
    const allowed = await requestLink({ email: email() }, ip(), { origin: config.WEB_URL });
    expect(allowed.status).toBe(202);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(config.WEB_URL);
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
  });
  it("saves interface preferences with PATCH /me/preferences and returns them from /auth/me", async () => {
    const cookie = await signIn(email());
    const patch = (body: unknown) =>
      fetch(`${base}/me/preferences`, {
        method: "PATCH",
        headers: { "content-type": "application/json", origin: config.WEB_URL, cookie },
        body: JSON.stringify(body),
      });
    const prefs = async () => ((await (await me(cookie)).json()) as { uiPrefs: unknown }).uiPrefs;

    expect(await prefs()).toBeNull();

    const first = await patch({ mode: "focus" });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ mode: "focus", theme: "system" });
    expect(await prefs()).toEqual({ mode: "focus", theme: "system" });

    expect((await patch({ theme: "dark" })).status).toBe(200);
    expect(await prefs()).toEqual({ mode: "focus", theme: "dark" });

    for (const body of [{}, { mode: "zen" }, { theme: "sepia" }, { mode: "classic", extra: 1 }]) {
      const res = await patch(body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as ErrorJson).error.code).toBe("validation");
    }
    expect(await prefs()).toEqual({ mode: "focus", theme: "dark" });

    const anonymous = await fetch(`${base}/me/preferences`, {
      method: "PATCH",
      headers: { "content-type": "application/json", origin: config.WEB_URL },
      body: JSON.stringify({ mode: "classic" }),
    });
    expect(anonymous.status).toBe(401);
  });
});
