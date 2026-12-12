import { exportJobs, type Db } from "@virta/schema/db";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it, vi } from "vitest";
import { sweepExports } from "./sweep-exports";
import type { ObjectStorage } from "@virta/schema/storage";
import type { SQL } from "drizzle-orm";

const list = vi.hoisted(() => vi.fn());
vi.mock(import("@aws-sdk/client-s3"), async (importOriginal) => ({
  ...(await importOriginal()),
  paginateListObjectsV2: list,
}));

function setup() {
  const where = vi.fn<(condition: SQL) => Promise<void>>().mockResolvedValue(undefined);
  const remove = vi.fn(() => ({ where }));
  const db = { delete: remove } as unknown as Db;
  const storage = {
    bucket: "test",
    client: {} as ObjectStorage["client"],
    delete: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  };
  return { db, storage, remove, where };
}

const now = Date.parse("2026-03-05T00:00:00Z");
const cutoff = new Date("2026-03-03T00:00:00Z");
const old = new Date(cutoff.getTime() - 1);

it("sweeps only expired export ZIPs across pages, including orphaned uploads", async () => {
  const { db, storage } = setup();
  list.mockReturnValueOnce([
    {
      Contents: [
        { Key: "exports/a.zip", LastModified: old },
        { Key: "exports/b.zip", LastModified: cutoff },
        { Key: "exports/c.zip", LastModified: new Date(now) },
        { Key: "exports/unknown.zip" },
        { Key: "exports/readme.txt", LastModified: old },
        { Key: "exports/../assets/private.zip", LastModified: old },
        { Key: "exports-other/private.zip", LastModified: old },
        { Key: "public/archive.zip", LastModified: old },
      ],
    },
    {},
    { Contents: [{ Key: "exports/ws/project/orphan.zip", LastModified: old }] },
  ]);
  await sweepExports(db, storage, 2, now);
  expect(list).toHaveBeenCalledWith(
    { client: storage.client },
    { Bucket: "test", Prefix: "exports/" },
  );
  expect(storage.delete.mock.calls).toEqual([["exports/a.zip"], ["exports/ws/project/orphan.zip"]]);
});

it("limits row cleanup to expired successful, failed and queued downloads", async () => {
  const { db, storage, remove, where } = setup();
  list.mockReturnValueOnce([]);
  await sweepExports(db, storage, 2, now);
  expect(remove).toHaveBeenCalledWith(exportJobs);
  const query = new PgDialect().sqlToQuery(where.mock.calls[0]![0]);
  expect(query.sql).toContain('"target" =');
  expect(query.sql).toContain('"status" in');
  expect(query.sql).toContain('"created_at" < ');
  expect(query.params).toEqual(["download", "succeeded", "failed", "queued", cutoff.toISOString()]);
});

it("propagates storage failures for BullMQ retry before pruning rows", async () => {
  const { db, storage, remove } = setup();
  list.mockReturnValueOnce([{ Contents: [{ Key: "exports/a.zip", LastModified: old }] }]);
  storage.delete.mockRejectedValueOnce(new Error("storage unavailable"));
  await expect(sweepExports(db, storage, 2, now)).rejects.toThrow("storage unavailable");
  expect(remove).not.toHaveBeenCalled();
});
