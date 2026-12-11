import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "../packages/schema/src/db";
import { loadEnv } from "./env";

const env = loadEnv();
const root = resolve(import.meta.dirname, "..");
const adminUrl = env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();

/** The migrations folder as it was before asset statuses: journal entries up to `0006`. */
function migrationsBefore(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), "virta-migrations-"));
  cpSync(resolve(root, "packages/schema/drizzle"), dir, { recursive: true });
  const journalPath = join(dir, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
    entries: { tag: string }[];
  };
  const index = journal.entries.findIndex((entry) => entry.tag === tag);
  journal.entries = journal.entries.slice(0, index);
  writeFileSync(journalPath, JSON.stringify(journal));
  return dir;
}

describe("asset status migration", () => {
  const admin = postgres(adminUrl, { max: 1 });
  let db: Db;
  const query = <T>(text: string, values: unknown[] = []) =>
    db.$client.query(text, values) as unknown as Promise<{ rows: T[] }>;
  const user = randomUUID();
  const workspace = randomUUID();

  /** An INSERT with the column set of an API older than the status column. */
  const insertLegacy = async (mime: string) => {
    const id = randomUUID();
    const sha = randomUUID().replaceAll("-", "").padEnd(64, "0");
    await query(
      `INSERT INTO assets (id, workspace_id, kind, name, mime, size, sha256, storage_key, created_by)
       VALUES ($1, $2, 'image', 'file', $3, 1, $4, $5, $6)`,
      [id, workspace, mime, sha, `ws/${workspace}/${sha}`, user],
    );
    return id;
  };
  const statusOf = async (id: string) =>
    (await query<{ status: string }>("SELECT status FROM assets WHERE id = $1", [id])).rows[0]
      ?.status;

  let legacySvg: string;
  let legacyPng: string;
  let dispatchedSvg: string;

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    db = createDb(testUrl);
    const before = migrationsBefore("0007_asset_status");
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
    legacySvg = await insertLegacy("image/svg+xml");
    legacyPng = await insertLegacy("image/png");
    dispatchedSvg = await insertLegacy("image/svg+xml");
    await query(
      "INSERT INTO asset_job_outbox (asset_id, queue, dispatched_at) VALUES ($1, 'asset-sanitize-svg', now())",
      [dispatchedSvg],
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

  it("holds existing SVGs back and queues their sanitization again", async () => {
    expect(await statusOf(legacySvg)).toBe("pending");
    expect(await statusOf(dispatchedSvg)).toBe("pending");
    expect(await statusOf(legacyPng)).toBe("ready");
    const outbox = await query<{ asset_id: string; dispatched_at: Date | null }>(
      "SELECT asset_id, dispatched_at FROM asset_job_outbox WHERE queue = 'asset-sanitize-svg' ORDER BY asset_id",
    );
    expect(outbox.rows).toEqual(
      [legacySvg, dispatchedSvg].sort().map((id) => ({ asset_id: id, dispatched_at: null })),
    );
  });

  const outboxOf = async (id: string) =>
    (
      await query<{ dispatched_at: Date | null }>(
        "SELECT dispatched_at FROM asset_job_outbox WHERE asset_id = $1 AND queue = 'asset-sanitize-svg'",
        [id],
      )
    ).rows;

  it("inserts SVGs as pending with a sanitization job, from any writer", async () => {
    const legacy = await insertLegacy("image/svg+xml");
    expect(await statusOf(legacy)).toBe("pending");
    expect(await outboxOf(legacy)).toEqual([{ dispatched_at: null }]);
    const png = await insertLegacy("image/png");
    expect(await statusOf(png)).toBe("ready");
    expect(await outboxOf(png)).toEqual([]);

    const explicit = randomUUID();
    const sha = "f".repeat(64);
    await query(
      `INSERT INTO assets (id, workspace_id, kind, name, mime, size, sha256, storage_key, created_by, status)
       VALUES ($1, $2, 'image', 'x.svg', 'image/svg+xml', 1, $3, $4, $5, 'ready')`,
      [explicit, workspace, sha, `ws/${workspace}/${sha}`, user],
    );
    expect(await statusOf(explicit)).toBe("pending");
    expect(await outboxOf(explicit)).toHaveLength(1);
  });

  it("gives every row of a bulk insert its sanitization job", async () => {
    const inserted = await query<{ id: string }>(
      `INSERT INTO assets (workspace_id, kind, name, mime, size, sha256, storage_key, created_by)
       SELECT $1::uuid, 'image', 'bulk.svg', 'image/svg+xml', 1, md5(n::text) || md5(n::text),
              'ws/' || $1::text || '/' || md5(n::text) || md5(n::text), $2::uuid
       FROM generate_series(1, 3) AS n
       RETURNING id`,
      [workspace, user],
    );
    expect(inserted.rows).toHaveLength(3);
    for (const { id } of inserted.rows) {
      expect(await statusOf(id)).toBe("pending");
      expect(await outboxOf(id)).toEqual([{ dispatched_at: null }]);
    }
  });

  it("follows mime changes both ways and lets the worker mark a sanitized SVG ready", async () => {
    await query("UPDATE assets SET status = 'ready' WHERE id = $1", [legacySvg]);
    expect(await statusOf(legacySvg)).toBe("ready");
    // Same mime written again: the gate is not re-armed.
    await query("UPDATE assets SET mime = 'image/svg+xml' WHERE id = $1", [legacySvg]);
    expect(await statusOf(legacySvg)).toBe("ready");

    // PNG to SVG: pending again, with its job re-armed.
    await query("UPDATE asset_job_outbox SET dispatched_at = now() WHERE asset_id = $1", [
      legacySvg,
    ]);
    await query("UPDATE assets SET mime = 'image/svg+xml', status = 'ready' WHERE id = $1", [
      legacyPng,
    ]);
    expect(await statusOf(legacyPng)).toBe("pending");
    expect(await outboxOf(legacyPng)).toEqual([{ dispatched_at: null }]);

    // SVG to PNG: no longer gated, whether it was pending or rejected.
    await query("UPDATE assets SET status = 'rejected' WHERE id = $1", [dispatchedSvg]);
    await query("UPDATE assets SET mime = 'image/png' WHERE id = ANY($1)", [
      [legacyPng, dispatchedSvg],
    ]);
    expect(await statusOf(legacyPng)).toBe("ready");
    expect(await statusOf(dispatchedSvg)).toBe("ready");
  });
});
