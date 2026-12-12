import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  Global,
  Injectable,
  Module,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { createApiTokenVerifier, findApiToken, hashApiToken } from "@virta/schema/api-tokens";
import {
  apiTokens,
  auditLog,
  createDb,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { RateLimitedError } from "@virta/schema/errors";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService } from "../audit/audit.service";
import { DomainExceptionFilter } from "../common/errors";
import { CONFIG } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { lockWorkspaceAsMember, type Tx } from "../workspaces/access";
import { ApiTokensModule } from "./api-tokens.module";
import { ApiTokensService } from "./api-tokens.service";
import type { ApiTokenDto } from "./api-tokens.service";
import type { AuthenticatedRequest } from "../auth/current-user";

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

// Test-only stand-in for the real authentication: trusts a header, never used in production code.
@Injectable()
class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest & { headers: Record<string, string> }>();
    const id = request.headers["x-test-user"];
    if (id) request.userId = id;
    return true;
  }
}

let db: Db;
const redis = new Redis(redisUrl);
@Global()
@Module({
  providers: [
    { provide: DB, useFactory: () => db },
    { provide: REDIS, useValue: redis },
    { provide: CONFIG, useValue: {} },
  ],
  exports: [DB, REDIS, CONFIG],
})
class TestInfraModule {}

@Module({
  imports: [TestInfraModule, ApiTokensModule],
  providers: [
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
    { provide: APP_GUARD, useClass: TestAuthGuard },
  ],
})
class TestAppModule {}

type TokenDto = {
  id: string;
  name: string;
  scopes: string[];
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
};

describe("personal API tokens", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let app: INestApplication;
  let base: string;
  let service: ApiTokensService;
  const workspaceId = randomUUID();
  const editor = randomUUID();
  const viewer = randomUUID();
  const other = randomUUID();
  const stranger = randomUUID();
  const client = () => `test-${randomUUID()}`;

  const call = (method: string, path: string, user?: string, body?: unknown) =>
    fetch(`${base}/workspaces/${workspaceId}/api-tokens${path}`, {
      method,
      headers: {
        ...(user ? { "x-test-user": user } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? null : JSON.stringify(body),
    });

  const create = async (user: string, body: Record<string, unknown> = {}) => {
    const res = await call("POST", "", user, {
      name: "Laptop",
      scopes: ["read", "write"],
      expiresInDays: 30,
      ...body,
    });
    expect(res.status).toBe(201);
    return (await res.json()) as { token: TokenDto; secret: string };
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await db.insert(users).values(
      [editor, viewer, other, stranger].map((id, index) => ({
        id,
        email: `u${index}-${id}@example.com`,
        name: `U${index}`,
      })),
    );
    await db.insert(workspaces).values({ id: workspaceId, name: "W", slug: `w-${workspaceId}` });
    await db.insert(workspaceMembers).values([
      { workspaceId, userId: editor, role: "editor" },
      { workspaceId, userId: viewer, role: "viewer" },
      { workspaceId, userId: other, role: "admin" },
    ]);
    const moduleRef = await Test.createTestingModule({ imports: [TestAppModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
    service = app.get(ApiTokensService);
  });

  afterAll(async () => {
    await app.close();
    await db.$client.end();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("shows the secret once at creation and stores only its digest", async () => {
    const { token, secret } = await create(editor, {
      name: "  Claude Code  ",
      scopes: ["write", "read", "write"],
    });
    expect(secret).toMatch(/^vrt_[A-Za-z0-9_-]{43}$/);
    expect(token).toMatchObject({
      name: "Claude Code",
      scopes: ["read", "write"],
      prefix: secret.slice(0, 12),
      lastUsedAt: null,
    });
    const days = (Date.parse(token.expiresAt ?? "") - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);

    const [row] = await db.select().from(apiTokens).where(eq(apiTokens.id, token.id));
    expect(row?.hash).toBe(hashApiToken(secret));
    expect(JSON.stringify(row)).not.toContain(secret);

    const list = await call("GET", "", editor);
    expect(list.status).toBe(200);
    const text = await list.text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain(row?.hash ?? "-");
    expect((JSON.parse(text) as TokenDto[]).map((item) => item.id)).toContain(token.id);
  });

  it("verifies a live token, records its last use, and fails once revoked", async () => {
    const { token, secret } = await create(editor, { expiresInDays: null });
    expect(token.expiresAt).toBeNull();
    expect(await service.verify(secret, client())).toEqual({
      tokenId: token.id,
      name: "Laptop",
      userId: editor,
      workspaceId,
      role: "editor",
      scopes: ["read", "write"],
    });
    const [used] = await db.select().from(apiTokens).where(eq(apiTokens.id, token.id));
    expect(used?.lastUsedAt).toBeInstanceOf(Date);

    const event = vi.spyOn(app.get(AccessEventsService), "changed");
    try {
      expect((await call("DELETE", `/${token.id}`, editor)).status).toBe(204);
      expect(event).toHaveBeenCalledWith({ workspaceId, userId: editor });
    } finally {
      event.mockRestore();
    }
    expect(await service.verify(secret, client())).toBeNull();
    const list = (await (await call("GET", "", editor)).json()) as TokenDto[];
    expect(list.map((item) => item.id)).not.toContain(token.id);
    // The row stays, marked revoked, so its agent sessions keep their history.
    const [revoked] = await db.select().from(apiTokens).where(eq(apiTokens.id, token.id));
    expect(revoked?.revokedAt).toBeInstanceOf(Date);
    expect((await call("DELETE", `/${token.id}`, editor)).status).toBe(404);

    const audit = await db
      .select({ action: auditLog.action, meta: auditLog.meta })
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.target, token.id)));
    expect(audit.map((entry) => entry.action).sort()).toEqual([
      "agent.token_create",
      "agent.token_revoke",
    ]);
    expect(JSON.stringify(audit)).not.toContain(secret);
  });

  it("fails for expired, malformed and unknown tokens, and for former members", async () => {
    const { token, secret } = await create(editor);
    await db
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiTokens.id, token.id));
    expect(await service.verify(secret, client())).toBeNull();
    expect(await service.verify("not-a-token", client())).toBeNull();
    expect(await service.verify(`${secret.slice(0, 12)}${"A".repeat(35)}`, client())).toBeNull();

    const { secret: adminSecret } = await create(other);
    expect(await service.verify(adminSecret, client())).not.toBeNull();
    await db
      .delete(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, other)),
      );
    expect(await service.verify(adminSecret, client())).toBeNull();
    // Invited back, the member does not get the old secret back.
    await db.insert(workspaceMembers).values({ workspaceId, userId: other, role: "admin" });
    expect(await service.verify(adminSecret, client())).toBeNull();
    expect(((await (await call("GET", "", other)).json()) as TokenDto[]).length).toBe(0);
  });

  it("narrows the scopes to what the owner's current role allows", async () => {
    const { secret } = await create(editor, {
      scopes: ["read", "write", "comment", "lock", "wireframe"],
    });
    const setRole = (role: "editor" | "viewer") =>
      db
        .update(workspaceMembers)
        .set({ role })
        .where(
          and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, editor)),
        );
    expect((await service.verify(secret, client()))?.scopes).toEqual([
      "read",
      "write",
      "comment",
      "lock",
      "wireframe",
    ]);
    await setRole("viewer");
    try {
      expect(await service.verify(secret, client())).toMatchObject({
        role: "viewer",
        scopes: ["read", "comment"],
      });
    } finally {
      await setRole("editor");
    }
  });

  it("records the last use at most once per window and never backwards", async () => {
    const { token, secret } = await create(editor);
    const lastUsed = async () =>
      (await db.select().from(apiTokens).where(eq(apiTokens.id, token.id)))[0]?.lastUsedAt;
    const verifier = createApiTokenVerifier({ db, redis });
    const first = new Date(Date.now() + 5 * 60_000);
    await verifier.verify(secret, client(), first);
    expect(await lastUsed()).toEqual(first);
    await verifier.verify(secret, client(), new Date(first.getTime() - 60 * 60_000));
    await verifier.verify(secret, client(), new Date(first.getTime() + 30_000));
    expect(await lastUsed()).toEqual(first);
    const later = new Date(first.getTime() + 61_000);
    await Promise.all([
      verifier.verify(secret, client(), later),
      verifier.verify(secret, client(), first),
    ]);
    expect(await lastUsed()).toEqual(later);
  });

  it("rate limits verification failures per client", async () => {
    const { secret } = await create(editor);
    const verifier = createApiTokenVerifier({ db, redis, maxFailures: 3, windowSeconds: 60 });
    const attacker = client();
    for (let attempt = 0; attempt < 3; attempt++) {
      expect(await verifier.verify(`vrt_${"x".repeat(43)}`, attacker)).toBeNull();
    }
    await expect(verifier.verify(secret, attacker)).rejects.toBeInstanceOf(RateLimitedError);
    expect(await verifier.verify(secret, client())).not.toBeNull();

    // Successes give their attempt back: a busy legitimate client is never limited.
    const steady = client();
    for (let attempt = 0; attempt < 6; attempt++) {
      expect(await verifier.verify(secret, steady)).not.toBeNull();
    }
  });

  it("revokes a token whose creation raced its owner's removal", async () => {
    const member = randomUUID();
    await db.insert(users).values({ id: member, email: `${member}@example.com`, name: "M" });
    await db.insert(workspaceMembers).values({ workspaceId, userId: member, role: "editor" });
    let removal: Promise<void> | undefined;
    // Removes the owner the way MembersService does, after the permission check and before
    // the insert: the removal waits for the workspace lock that creation holds.
    class RacingService extends ApiTokensService {
      protected override async insertToken(
        tx: Tx,
        values: typeof apiTokens.$inferInsert,
      ): Promise<ApiTokenDto | undefined> {
        removal = db.transaction(async (other) => {
          await lockWorkspaceAsMember(other, workspaceId, editor);
          await other
            .delete(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, member),
              ),
            );
        });
        await delay(200);
        return super.insertToken(tx, values);
      }
    }
    const racing = new RacingService(db, redis, new AuditService(db), app.get(AccessEventsService));
    const { secret } = await racing.create(workspaceId, member, {
      name: "Race",
      scopes: ["read"],
      expiresInDays: 7,
    });
    await removal;
    await db.insert(workspaceMembers).values({ workspaceId, userId: member, role: "viewer" });
    expect(await service.verify(secret, client())).toBeNull();
    await expect(
      racing.create(workspaceId, randomUUID(), { name: "X", scopes: ["read"], expiresInDays: 7 }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("releases a success only into the window that admitted it", async () => {
    const { secret } = await create(editor);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolveGate) => {
      open = resolveGate;
    });
    const slow = createApiTokenVerifier({
      db,
      redis,
      maxFailures: 2,
      windowSeconds: 1,
      lookup: async (lookupDb, presented, now) => {
        await gate;
        return findApiToken(lookupDb, presented, now);
      },
    });
    const fast = createApiTokenVerifier({ db, redis, maxFailures: 2, windowSeconds: 1 });
    const key = client();
    const pending = slow.verify(secret, key);
    await delay(1200);
    // A new window: one failure counted in it.
    expect(await fast.verify(`vrt_${"z".repeat(43)}`, key)).toBeNull();
    open();
    expect(await pending).not.toBeNull();
    // The late success did not erase that failure: one more attempt, then the limit.
    expect(await fast.verify(`vrt_${"z".repeat(43)}`, key)).toBeNull();
    await expect(fast.verify(secret, key)).rejects.toBeInstanceOf(RateLimitedError);
  });

  it("does not spend the failure budget on database errors", async () => {
    const { secret } = await create(editor);
    let outage = 5;
    const verifier = createApiTokenVerifier({
      db,
      redis,
      maxFailures: 2,
      windowSeconds: 60,
      lookup: (lookupDb, presented, now) => {
        if (outage > 0) {
          outage -= 1;
          return Promise.reject(new Error("connection terminated"));
        }
        return findApiToken(lookupDb, presented, now);
      },
    });
    const key = client();
    for (let attempt = 0; attempt < 5; attempt++) {
      await expect(verifier.verify(secret, key)).rejects.toThrow("connection terminated");
    }
    expect(await verifier.verify(secret, key)).not.toBeNull();
  });

  it("admits no more concurrent attempts than the failure budget", async () => {
    const verifier = createApiTokenVerifier({ db, redis, maxFailures: 3, windowSeconds: 60 });
    const attacker = client();
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => verifier.verify(`vrt_${"y".repeat(43)}`, attacker)),
    );
    // A fulfilled call reached the database lookup; a rejected one was refused before it.
    const admitted = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    expect(admitted).toHaveLength(3);
    expect(refused).toHaveLength(17);
    for (const result of refused) {
      expect(result.reason).toBeInstanceOf(RateLimitedError);
    }
  });

  it("lets viewers list but not create tokens, and keeps non-members out", async () => {
    expect((await call("GET", "", viewer)).status).toBe(200);
    const denied = await call("POST", "", viewer, {
      name: "Nope",
      scopes: ["read"],
      expiresInDays: 7,
    });
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { error: { code: string } }).error.code).toBe("forbidden");
    expect((await call("GET", "", stranger)).status).toBe(403);
    expect((await call("GET", "")).status).toBe(401);
  });

  it("revokes only the caller's own tokens", async () => {
    const { token } = await create(editor);
    expect((await call("DELETE", `/${token.id}`, viewer)).status).toBe(404);
    expect((await call("DELETE", `/${randomUUID()}`, editor)).status).toBe(404);
    const list = (await (await call("GET", "", viewer)).json()) as TokenDto[];
    expect(list).toEqual([]);
  });

  it("validates the name, the scopes and the expiry", async () => {
    for (const body of [
      { name: " ", scopes: ["read"], expiresInDays: 7 },
      { name: "x".repeat(81), scopes: ["read"], expiresInDays: 7 },
      { name: "A", scopes: [], expiresInDays: 7 },
      { name: "A", scopes: ["admin"], expiresInDays: 7 },
      { name: "A", scopes: ["read"], expiresInDays: 5 },
      { name: "A", scopes: ["read"] },
      { name: "A", scopes: ["read"], expiresInDays: 7, hash: "x" },
    ]) {
      const res = await call("POST", "", editor, body);
      expect(res.status).toBe(400);
    }
  });
});
