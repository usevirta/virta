import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Test } from "@nestjs/testing";
import {
  auditLog,
  createDb,
  projectGuests,
  projects,
  users,
  workspaceInvites,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../../app.module";
import { AuditService } from "../../audit/audit.service";
import { configureHttp } from "../../common/http";
import { CONFIG, loadConfig, type Config } from "../../config/config";
import { UsersService } from "../../users/users.service";
import { fakeProviders, type FakeAccounts } from "./fake-providers.fixtures";
import { GITHUB_TOKEN_URL } from "./github.strategy";
import { GOOGLE_TOKEN_URL } from "./google.strategy";
import { OAUTH_FETCH } from "./oauth-provider";
import type { NestExpressApplication } from "@nestjs/platform-express";

const root = resolve(import.meta.dirname, "../../../../..");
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

describe("auth: OAuth sign-in with mocked providers", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let accounts: FakeAccounts = {};
  const provider = fakeProviders(() => accounts);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let config: Config;

  const email = () => `user-${randomUUID()}@example.com`;
  const cookiePair = (res: Response, name: string): string | undefined =>
    res.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`))
      ?.split(";")[0];

  /** Starts a flow; returns the state the provider would echo and the browser's state cookie. */
  const start = async (id: string, from = "10.0.0.1") => {
    const res = await fetch(`${base}/auth/oauth/${id}/start`, {
      redirect: "manual",
      headers: { "x-forwarded-for": from },
    });
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("location") ?? "");
    const cookie = cookiePair(res, "virta_oauth_state");
    if (!cookie) throw new Error("No state cookie");
    return { location, state: location.searchParams.get("state") ?? "", cookie };
  };

  const callback = (id: string, params: Record<string, string>, cookie?: string) =>
    fetch(`${base}/auth/oauth/${id}/callback?${new URLSearchParams(params).toString()}`, {
      redirect: "manual",
      headers: cookie ? { cookie } : {},
    });

  /** Full happy-path sign-in; returns the callback response. */
  const signIn = async (id: string, sessionCookie?: string) => {
    const flow = await start(id);
    const cookie = [flow.cookie, sessionCookie].filter(Boolean).join("; ");
    return callback(id, { code: "provider-code", state: flow.state }, cookie);
  };

  const me = (cookie: string) => fetch(`${base}/auth/me`, { headers: { cookie } });
  const loginError = (code: string) => `${config.WEB_URL}/login?authError=${code}`;
  const usersWithEmail = (address: string) =>
    db.select({ id: users.id }).from(users).where(eq(users.email, address));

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
      AUTH_MAGIC_LINK: "true",
      OIDC_ISSUER: "",
      OIDC_CLIENT_ID: "",
      OIDC_CLIENT_SECRET: "",
      GOOGLE_CLIENT_ID: "google-client",
      GOOGLE_CLIENT_SECRET: "google-secret",
      GITHUB_CLIENT_ID: "github-client",
      GITHUB_CLIENT_SECRET: "github-secret",
      OAUTH_START_IP_LIMIT: "3",
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CONFIG)
      .useValue(config)
      .overrideProvider(OAUTH_FETCH)
      .useValue(provider.fetch)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttp(app, config);
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });

  beforeEach(async () => {
    accounts = {};
    provider.calls.length = 0;
    // Each test starts from a clean rate-limit window.
    for (const key of await redis.keys("ratelimit:oauth:*")) await redis.del(key);
  });

  afterAll(async () => {
    await app.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("lists email and the configured OAuth providers", async () => {
    const res = await fetch(`${base}/auth/providers`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(["email", "google", "github"]);
  });

  it("redirects to the provider with PKCE, a stored state and a short-lived state cookie", async () => {
    const res = await fetch(`${base}/auth/oauth/google/start`, { redirect: "manual" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const setCookie = res.headers.getSetCookie().join("\n");
    expect(setCookie).toMatch(/virta_oauth_state=[\w-]{43}; Max-Age=600;/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.searchParams.get("redirect_uri")).toBe(
      `${config.API_URL}/auth/oauth/google/callback`,
    );
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    const state = location.searchParams.get("state") ?? "";
    expect(await redis.keys("oauth-state:*")).not.toContain(`oauth-state:${state}`);
    expect(await redis.keys("oauth-state:*")).toHaveLength(1);
  });

  it("keeps a pending member and guest linked across OIDC email changes", async () => {
    const accounts = app.get(UsersService);
    const address = email();
    const user = await accounts.findOrCreateByEmail(address, null);
    const owner = await accounts.findOrCreateByEmail(email(), null);
    const membership = randomUUID();
    const guest = randomUUID();
    const projectId = randomUUID();
    const inviteId = randomUUID();
    await db
      .insert(workspaces)
      .values([membership, guest].map((id) => ({ id, name: "Team", slug: id })));
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: membership, userId: user.id, role: "viewer" });
    await db.insert(workspaceInvites).values({
      id: inviteId,
      workspaceId: membership,
      userId: user.id,
      email: address,
      role: "viewer",
    });
    await db.insert(projects).values({
      id: projectId,
      workspaceId: guest,
      slug: projectId,
      name: "Design",
      createdBy: owner.id,
    });
    await db
      .insert(projectGuests)
      .values({ projectId, userId: user.id, invitedBy: owner.id, permission: "view" });
    const identity = {
      issuer: "https://auth.example.com/",
      subject: randomUUID(),
      email: address.toUpperCase(),
    };
    expect(await accounts.findOrLinkIdentity(identity)).toMatchObject({ id: user.id });
    expect(await accounts.acceptInvite(inviteId, user.email)).toBe(true);
    expect(await accounts.findOrLinkIdentity({ ...identity, email: owner.email })).toMatchObject({
      id: user.id,
      email: address,
    });
    expect(await accounts.findOrLinkIdentity({ ...identity, subject: randomUUID() })).toBeNull();
    await app.get(AuditService).recordOidcLogin(user.id);
    const rows = await db.select().from(auditLog).where(eq(auditLog.actorId, user.id));
    expect(rows.map((row) => row.workspaceId).sort()).toEqual([membership, guest].sort());
    for (const row of rows)
      expect(row).toMatchObject({ action: "auth.login", meta: { method: "oidc" } });
  });

  it("serializes concurrent first sign-ins for the same OIDC subject", async () => {
    const accounts = app.get(UsersService);
    const identity = { issuer: "https://auth.example.com/", subject: randomUUID(), email: email() };
    const [first, second] = await Promise.all([
      accounts.findOrLinkIdentity(identity),
      accounts.findOrLinkIdentity(identity),
    ]);
    expect(first?.id).toBeDefined();
    expect(second?.id).toBe(first?.id);
    expect(await usersWithEmail(identity.email)).toHaveLength(1);
  });

  it("creates a new user from a verified Google email and opens a session", async () => {
    const address = email();
    accounts = { google: { email: address.toUpperCase(), email_verified: true } };
    const res = await signIn("google");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`${config.WEB_URL}/`);
    expect(res.headers.getSetCookie().join("\n")).toMatch(/virta_oauth_state=;/);
    const session = cookiePair(res, "virta_session");
    if (!session) throw new Error("No session cookie");
    expect(await (await me(session)).json()).toMatchObject({ email: address });
    expect(await usersWithEmail(address)).toHaveLength(1);
  });

  it("reuses an existing account whose email differs only in case", async () => {
    const [existing] = await db
      .insert(users)
      .values({ email: "Grace.Hopper@Example.com", name: "Grace" })
      .returning({ id: users.id });
    accounts = {
      github: [{ email: "grace.hopper@example.com", primary: true, verified: true }],
    };
    const res = await signIn("github");
    expect(res.headers.get("location")).toBe(`${config.WEB_URL}/`);
    const profile = (await (await me(cookiePair(res, "virta_session") ?? "")).json()) as {
      id: string;
    };
    expect(profile.id).toBe(existing?.id);
    expect(await usersWithEmail("grace.hopper@example.com")).toHaveLength(1);
  });

  it.each(["google", "github"])("rejects an unverified %s email", async (id) => {
    const address = email();
    accounts = {
      google: { email: address, email_verified: false },
      github: [{ email: address, primary: true, verified: false }],
    };
    const res = await signIn(id);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(loginError("oauth_email_unverified"));
    expect(cookiePair(res, "virta_session")).toBeUndefined();
    expect(await usersWithEmail(address)).toHaveLength(0);
  });

  it("accepts a state only once", async () => {
    accounts = { google: { email: email(), email_verified: true } };
    const flow = await start("google");
    const params = { code: "provider-code", state: flow.state };
    expect((await callback("google", params, flow.cookie)).headers.get("location")).toBe(
      `${config.WEB_URL}/`,
    );
    const replay = await callback("google", params, flow.cookie);
    expect(replay.headers.get("location")).toBe(loginError("oauth_failed"));
  });

  it("rejects a state not bound to this browser without contacting the provider", async () => {
    accounts = { google: { email: email(), email_verified: true } };
    const victim = await start("google");
    const attacker = await start("google");
    const missing = await callback("google", { code: "provider-code", state: victim.state });
    expect(missing.headers.get("location")).toBe(loginError("oauth_failed"));
    const swapped = await callback(
      "google",
      { code: "provider-code", state: attacker.state },
      victim.cookie,
    );
    expect(swapped.headers.get("location")).toBe(loginError("oauth_failed"));
    expect(provider.calls.filter((call) => call.url === GOOGLE_TOKEN_URL)).toHaveLength(0);
  });

  it("rejects a state issued for another provider", async () => {
    const flow = await start("google");
    const res = await callback("github", { code: "provider-code", state: flow.state }, flow.cookie);
    expect(res.headers.get("location")).toBe(loginError("oauth_failed"));
    expect(provider.calls.filter((call) => call.url === GITHUB_TOKEN_URL)).toHaveLength(0);
  });

  it("maps provider errors to fixed codes and never reflects input", async () => {
    const denied = await start("github");
    const res = await callback(
      "github",
      { error: "access_denied", state: denied.state },
      denied.cookie,
    );
    expect(res.headers.get("location")).toBe(loginError("oauth_denied"));
    const other = await start("github");
    const odd = await callback(
      "github",
      { error: "<script>alert(1)</script>", state: other.state },
      other.cookie,
    );
    expect(odd.headers.get("location")).toBe(loginError("oauth_failed"));
  });

  it("reports a failed code exchange as oauth_failed", async () => {
    const flow = await start("google");
    const res = await callback("google", { code: "forged-code", state: flow.state }, flow.cookie);
    expect(res.headers.get("location")).toBe(loginError("oauth_failed"));
  });

  it("rotates an existing session on sign-in", async () => {
    accounts = { google: { email: email(), email_verified: true } };
    const first = cookiePair(await signIn("google"), "virta_session") ?? "";
    const second = cookiePair(await signIn("google", first), "virta_session") ?? "";
    expect(second).not.toBe(first);
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
  });

  it("rejects unknown providers and rate-limits starts per IP", async () => {
    expect((await fetch(`${base}/auth/oauth/facebook/start`, { redirect: "manual" })).status).toBe(
      400,
    );
    for (let i = 0; i < 3; i++) await start("github", "10.9.9.9");
    const res = await fetch(`${base}/auth/oauth/github/start`, {
      redirect: "manual",
      headers: { "x-forwarded-for": "10.9.9.9" },
    });
    expect(res.status).toBe(429);
  });
});
