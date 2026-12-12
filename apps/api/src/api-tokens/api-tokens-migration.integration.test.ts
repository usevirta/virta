import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findApiToken, hashApiToken } from "@virta/schema/api-tokens";
import { createDb, type Db } from "@virta/schema/db";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();

/** The migrations folder as it was before `tag`: journal entries up to the one before it. */
function migrationsBefore(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), "virta-migrations-"));
  cpSync(resolve(root, "packages/schema/drizzle"), dir, { recursive: true });
  const journalPath = join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  if (index < 0) throw new Error(`Unknown migration ${tag}`);
  journal.entries = journal.entries.slice(0, index);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

describe("api token prefix migration", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let db: Db;
  const query = <T>(text: string, values: unknown[] = []) =>
    db.$client.query(text, values) as unknown as Promise<{ rows: T[] }>;
  const user = randomUUID();
  const workspace = randomUUID();
  const project = randomUUID();
  const token = randomUUID();
  const session = randomUUID();
  const active = randomUUID();
  const secretHash = "a".repeat(64);
  // A token in the shape a pre-prefix row could have: its digest is all the table holds.
  const legacySecret = `vrt_${"L".repeat(43)}`;

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    db = createDb(testUrl);
    const before = migrationsBefore("0008_api_tokens_prefix");
    try {
      await migrate(db, { migrationsFolder: before });
    } finally {
      rmSync(before, { recursive: true });
    }
    await query("INSERT INTO users (id, email, name) VALUES ($1, $2, 'Ada')", [
      user,
      `${user}@example.com`,
    ]);
    await query("INSERT INTO workspaces (id, name, slug) VALUES ($1, 'Studio', $2)", [
      workspace,
      `studio-${workspace}`,
    ]);
    await query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'editor')",
      [workspace, user],
    );
    await query(
      "INSERT INTO projects (id, workspace_id, name, slug, created_by) VALUES ($1, $2, 'P', 'p', $3)",
      [project, workspace, user],
    );
    await query(
      `INSERT INTO api_tokens (id, user_id, workspace_id, name, scopes, hash)
       VALUES ($1, $2, $3, 'legacy', '{read,write}', $4)`,
      [token, user, workspace, hashApiToken(legacySecret)],
    );
    await query(
      `INSERT INTO agent_sessions (id, token_id, project_id, client_name, ended_at)
       VALUES ($1, $2, $3, 'cli', now())`,
      [session, token, project],
    );
    const beforeLibrarySessions = migrationsBefore("0025_agent_library_sessions");
    try {
      await migrate(db, { migrationsFolder: beforeLibrarySessions });
    } finally {
      rmSync(beforeLibrarySessions, { recursive: true });
    }
    await query(
      `INSERT INTO agent_sessions (id, token_id, project_id, client_name, secret_hash)
       VALUES ($1, $2, $3, 'Studio', $4)`,
      [active, token, project, secretHash],
    );
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
  });

  afterAll(async () => {
    await db.$client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("preserves active and ended project sessions across migration 0025", async () => {
    const { rows } = await query(
      `SELECT id, token_id, project_id, library_id, client_name, secret_hash, ended_at IS NULL AS active
       FROM agent_sessions ORDER BY ended_at NULLS LAST`,
    );
    const target = { token_id: token, project_id: project, library_id: null };
    expect(rows).toEqual([
      { ...target, id: session, client_name: "cli", secret_hash: null, active: false },
      { ...target, id: active, client_name: "Studio", secret_hash: secretHash, active: true },
    ]);
  });

  it("keeps existing tokens and their agent sessions", async () => {
    const tokens = await query<{ id: string; prefix: string | null; revoked_at: Date | null }>(
      "SELECT id, prefix, revoked_at FROM api_tokens",
    );
    expect(tokens.rows).toEqual([{ id: token, prefix: null, revoked_at: null }]);
    const sessions = await query<{ id: string }>("SELECT id FROM agent_sessions WHERE id = $1", [
      session,
    ]);
    expect(sessions.rows).toEqual([{ id: session }]);
  });

  it("never verifies a token without a prefix, even with the matching secret", async () => {
    expect(await findApiToken(db, legacySecret)).toBeNull();
  });

  it("revokes, without deleting, the tokens of a member who leaves", async () => {
    await query("DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2", [
      workspace,
      user,
    ]);
    const tokens = await query<{ revoked: boolean }>(
      "SELECT revoked_at IS NOT NULL AS revoked FROM api_tokens WHERE id = $1",
      [token],
    );
    expect(tokens.rows).toEqual([{ revoked: true }]);
    expect((await query("SELECT id FROM agent_sessions")).rows).toHaveLength(2);
  });
});
