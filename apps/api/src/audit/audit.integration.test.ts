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
import { createDb, users, workspaceMembers, workspaces, type Db } from "@virta/schema/db";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthGuard } from "../auth/auth.guard";
import { DomainExceptionFilter } from "../common/errors";
import { CONFIG } from "../config/config";
import { DB } from "../db/db.module";
import { AuditModule } from "./audit.module";
import { AuditService } from "./audit.service";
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
  providers: [
    { provide: DB, useFactory: () => db },
    { provide: CONFIG, useValue: {} },
  ],
  exports: [DB, CONFIG],
})
class TestDbModule {}

@Module({
  imports: [TestDbModule, AuditModule],
  providers: [{ provide: APP_FILTER, useClass: DomainExceptionFilter }],
})
class TestAppModule {}

describe("audit log listing", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let app: INestApplication;
  let base: string;
  const workspaceId = randomUUID();
  const otherWorkspaceId = randomUUID();
  const adminUser = randomUUID();
  const editorUser = randomUUID();
  const strangerUser = randomUUID();

  const get = (path: string, user?: string) =>
    fetch(`${base}${path}`, { headers: user ? { "x-test-user": user } : {} });

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await db.insert(users).values([
      { id: adminUser, email: "a@example.com", name: "A" },
      { id: editorUser, email: "e@example.com", name: "E" },
      { id: strangerUser, email: "s@example.com", name: "S" },
    ]);
    await db.insert(workspaces).values([
      { id: workspaceId, name: "W", slug: "w" },
      { id: otherWorkspaceId, name: "O", slug: "o" },
    ]);
    await db.insert(workspaceMembers).values([
      { workspaceId, userId: adminUser, role: "admin" },
      { workspaceId, userId: editorUser, role: "editor" },
    ]);

    const audit = new AuditService(db);
    for (let i = 0; i < 5; i++) {
      await audit.record({
        workspaceId,
        actorId: adminUser,
        actorKind: "user",
        action: "workspace.update",
        target: `t${i}`,
        meta: { i, token: "secret" },
      });
    }
    await audit.record({
      workspaceId: otherWorkspaceId,
      actorId: null,
      actorKind: "user",
      action: "workspace.create",
    });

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
    const res = await get(`/workspaces/${workspaceId}/audit`);
    expect(res.status).toBe(401);
  });

  it("forbids non-admin members and non-members", async () => {
    for (const user of [editorUser, strangerUser]) {
      const res = await get(`/workspaces/${workspaceId}/audit`, user);
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("forbidden");
    }
  });

  it("rejects invalid query and cursor values", async () => {
    expect((await get(`/workspaces/${workspaceId}/audit?limit=0`, adminUser)).status).toBe(400);
    expect((await get(`/workspaces/${workspaceId}/audit?limit=101`, adminUser)).status).toBe(400);
    expect((await get(`/workspaces/${workspaceId}/audit?cursor=garbage`, adminUser)).status).toBe(
      400,
    );
    expect((await get(`/workspaces/not-a-uuid/audit`, adminUser)).status).toBe(400);
  });

  it("pages newest first without gaps or duplicates, scoped to the workspace", async () => {
    const seen: number[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const qs = new URLSearchParams({ limit: "2" });
      if (cursor) qs.set("cursor", cursor);
      const res = await get(`/workspaces/${workspaceId}/audit?${qs.toString()}`, adminUser);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Page;
      for (const item of body.items) {
        expect(item.workspaceId).toBe(workspaceId);
        seen.push(item.id);
      }
      cursor = body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toEqual([...seen].sort((x, y) => y - x));
  });

  it("stores redacted meta", async () => {
    const res = await get(`/workspaces/${workspaceId}/audit?limit=1`, adminUser);
    const body = (await res.json()) as Page;
    expect(body.items[0]?.meta["token"]).toBe("[redacted]");
  });
});

type Page = {
  items: { id: number; workspaceId: string; meta: Record<string, unknown> }[];
  nextCursor: string | null;
};
