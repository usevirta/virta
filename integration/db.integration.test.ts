import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDb,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "../packages/schema/src/db";
import { loadEnv } from "./env";

const env = loadEnv();
const adminUrl = env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();

function migrate(): string {
  return execFileSync("pnpm", ["db:migrate"], {
    cwd: import.meta.dirname + "/..",
    env: { ...process.env, DATABASE_URL: testUrl },
    encoding: "utf8",
  });
}

describe("database schema (identity and projects)", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let db: Db;

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    migrate();
    db = createDb(testUrl);
  });

  afterAll(async () => {
    await db.$client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("is idempotent when migrations are applied again", async () => {
    expect(() => migrate()).not.toThrow();
    const rows = await db.$client.query("SELECT count(*)::int AS n FROM users");
    expect(rows.rows[0]).toEqual({ n: 0 });
  });

  it("inserts and reads back a user, workspace, member and project", async () => {
    const [user] = await db
      .insert(users)
      .values({ email: "ada@example.com", name: "Ada" })
      .returning();
    const [workspace] = await db
      .insert(workspaces)
      .values({ name: "Acme", slug: "acme" })
      .returning();
    if (!user || !workspace) throw new Error("insert failed");
    await db
      .insert(workspaceMembers)
      .values({ workspaceId: workspace.id, userId: user.id, role: "admin" });
    const [project] = await db
      .insert(projects)
      .values({ workspaceId: workspace.id, name: "Site", slug: "site", createdBy: user.id })
      .returning();
    if (!project) throw new Error("insert failed");

    const member = await db.query.workspaceMembers.findFirst({
      where: eq(workspaceMembers.workspaceId, workspace.id),
    });
    const found = await db.select().from(projects).where(eq(projects.id, project.id));
    expect(member).toEqual({ workspaceId: workspace.id, userId: user.id, role: "admin" });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ workspaceId: workspace.id, slug: "site", archivedAt: null });
    expect(user.locale).toBeNull();
  });

  it("enforces case-insensitive unique emails", async () => {
    await db.insert(users).values({ email: "Grace@Example.com", name: "Grace" });
    await expect(
      db.insert(users).values({ email: "grace@example.COM", name: "Grace 2" }),
    ).rejects.toThrow();
    const rows = await db.select().from(users).where(eq(users.email, "GRACE@EXAMPLE.COM"));
    expect(rows).toHaveLength(1);
  });
});
