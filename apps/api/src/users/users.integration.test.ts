import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  Global,
  Injectable,
  Module,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { createDb, users, type Db } from "@virta/schema/db";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthGuard } from "../auth/auth.guard";
import { DomainExceptionFilter } from "../common/errors";
import { DB } from "../db/db.module";
import { UsersModule } from "./users.module";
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
@Global()
@Module({
  providers: [{ provide: DB, useFactory: () => db }],
  exports: [DB],
})
class TestDbModule {}

@Module({
  imports: [TestDbModule, UsersModule],
  providers: [{ provide: APP_FILTER, useClass: DomainExceptionFilter }],
})
class TestAppModule {}

describe("PATCH /me/locale", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let app: INestApplication;
  let base: string;
  const userId = randomUUID();

  const patch = (body: unknown, user?: string) =>
    fetch(`${base}/me/locale`, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) },
      body: JSON.stringify(body),
    });

  const storedLocale = async () =>
    (await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId)))[0]?.locale;

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await db.insert(users).values({ id: userId, email: "u@example.com", name: "U" });

    const moduleRef = await Test.createTestingModule({ imports: [TestAppModule] })
      .overrideGuard(AuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  });

  afterAll(async () => {
    await app.close();
    await db.$client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("rejects unauthenticated requests", async () => {
    expect((await patch({ locale: "it" })).status).toBe(401);
  });

  it("stores a supported locale", async () => {
    const res = await patch({ locale: "it" }, userId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ locale: "it" });
    expect(await storedLocale()).toBe("it");

    expect((await patch({ locale: "en" }, userId)).status).toBe(200);
    expect(await storedLocale()).toBe("en");
  });

  it("rejects locales other than en and it and leaves the stored value alone", async () => {
    for (const body of [{ locale: "fr" }, { locale: "" }, { locale: "IT" }, {}, { locale: 1 }]) {
      const res = await patch(body, userId);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("validation");
    }
    expect(await storedLocale()).toBe("en");
  });

  it("answers 404 for an unknown user id", async () => {
    expect((await patch({ locale: "it" }, randomUUID())).status).toBe(404);
  });
});
