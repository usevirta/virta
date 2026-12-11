import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { assets, createDb, users, workspaces, type Db } from "@virta/schema/db";
import { ASSET_JOB_OPTIONS, QUEUE_NAMES, assetJobId } from "@virta/schema/queues";
import { assetStorageKey, ObjectStorage, storageEnvShape } from "@virta/schema/storage";
import { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createAssetWorker, stopWorker } from "../queues";
import { readAll, sanitizeSvgAsset, type SanitizeSvgDeps } from "./sanitize-svg";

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
  url.pathname = "/7";
  return url.toString();
})();

const sha256 = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

describe("SVG sanitization job", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const user = randomUUID();
  const workspace = randomUUID();
  const keys: string[] = [];
  let db: Db;

  /** A pending SVG asset whose upload holds `source`. */
  const pendingSvg = async (source: string) => {
    const bytes = Buffer.from(source);
    const storageKey = assetStorageKey(workspace, sha256(bytes));
    await storage.put(storageKey, bytes, "image/svg+xml");
    keys.push(storageKey);
    const [row] = await db
      .insert(assets)
      .values({
        workspaceId: workspace,
        kind: "image",
        name: "logo.svg",
        mime: "image/svg+xml",
        size: bytes.length,
        sha256: sha256(bytes),
        storageKey,
        status: "pending",
        createdBy: user,
      })
      .returning();
    if (!row) throw new Error("insert failed");
    return row;
  };

  const deps = (overrides: Partial<SanitizeSvgDeps> = {}): SanitizeSvgDeps => ({
    db,
    storage,
    maxBytes: 64 * 1024,
    ...overrides,
  });

  const reload = async (id: string) => {
    const [row] = await db.select().from(assets).where(eq(assets.id, id));
    if (!row) throw new Error("asset missing");
    return row;
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await db.insert(users).values({ id: user, email: `${user}@example.com`, name: "Ada" });
    await db
      .insert(workspaces)
      .values({ id: workspace, name: "Studio", slug: `studio-${workspace}` });
  });

  afterAll(async () => {
    for (const key of keys) await storage.delete(key);
    storage.close();
    await db.$client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("stores the sanitized SVG under its own key and makes the asset ready, once", async () => {
    const asset = await pendingSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" id="${randomUUID()}"><script>alert(2)</script><rect width="4" height="4"/></svg>`,
    );
    const result = await sanitizeSvgAsset(deps(), asset.id);
    expect(result).toMatchObject({ status: "sanitized" });

    const ready = await reload(asset.id);
    keys.push(ready.storageKey);
    expect(ready.status).toBe("ready");
    expect(ready.sha256).not.toBe(asset.sha256);
    expect(ready.storageKey).toBe(assetStorageKey(workspace, ready.sha256));
    const body = await storage.get(ready.storageKey);
    if (!body) throw new Error("sanitized object missing");
    const stored = await readAll(body);
    expect(sha256(stored)).toBe(ready.sha256);
    expect(stored.length).toBe(ready.size);
    expect(stored.toString()).not.toMatch(/alert|script|onload/);
    expect(stored.toString()).toContain("<rect");

    // Delivered again: nothing changes.
    expect(await sanitizeSvgAsset(deps(), asset.id)).toEqual({
      status: "skipped",
      reason: "not-pending",
    });
    expect(await reload(asset.id)).toEqual(ready);
  });

  it("rejects an SVG that cannot be sanitized", async () => {
    const asset = await pendingSvg(
      `<svg xmlns="http://www.w3.org/2000/svg"><g id="${randomUUID()}">`,
    );
    expect(await sanitizeSvgAsset(deps(), asset.id)).toMatchObject({ status: "rejected" });
    expect((await reload(asset.id)).status).toBe("rejected");
  });

  it("rejects bytes that are not UTF-8 and SVGs over the size limit", async () => {
    const latin1 = await pendingSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}"/>`,
    );
    const bytes = Buffer.concat([
      Buffer.from("<svg>"),
      Buffer.from([0xff, 0xfe]),
      Buffer.from("</svg>"),
    ]);
    const invalid = {
      put: storage.put.bind(storage),
      get: () => Promise.resolve(Readable.from([bytes])),
    };
    expect(await sanitizeSvgAsset(deps({ storage: invalid }), latin1.id)).toEqual({
      status: "rejected",
      reason: "not UTF-8",
    });

    const big = await pendingSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}">${"<g/>".repeat(100)}</svg>`,
    );
    expect(await sanitizeSvgAsset(deps({ maxBytes: 100 }), big.id)).toMatchObject({
      status: "rejected",
    });
    // The row size can understate the object: the stream is capped too.
    const understated = await pendingSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}">${"<g/>".repeat(100)}</svg>`,
    );
    await db.update(assets).set({ size: 10 }).where(eq(assets.id, understated.id));
    expect(await sanitizeSvgAsset(deps({ maxBytes: 100 }), understated.id)).toEqual({
      status: "rejected",
      reason: "Larger than 100 bytes",
    });
  });

  it("leaves the asset pending when reading the object fails, so the job is retried", async () => {
    const asset = await pendingSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}"/>`,
    );
    const interrupted = {
      put: storage.put.bind(storage),
      get: () =>
        Promise.resolve(
          new Readable({
            read() {
              this.push(Buffer.from("<svg xmlns="));
              this.destroy(new Error("connection reset"));
            },
          }),
        ),
    };
    await expect(sanitizeSvgAsset(deps({ storage: interrupted }), asset.id)).rejects.toThrow(
      "connection reset",
    );
    expect((await reload(asset.id)).status).toBe("pending");
    expect(await sanitizeSvgAsset(deps(), asset.id)).toMatchObject({ status: "sanitized" });
    keys.push((await reload(asset.id)).storageKey);
  });

  it("skips missing assets and non-SVG assets", async () => {
    expect(await sanitizeSvgAsset(deps(), randomUUID())).toEqual({
      status: "skipped",
      reason: "asset-missing",
    });
    const [png] = await db
      .insert(assets)
      .values({
        workspaceId: workspace,
        kind: "image",
        name: "x.png",
        mime: "image/png",
        size: 1,
        sha256: "a".repeat(64),
        storageKey: assetStorageKey(workspace, "a".repeat(64)),
        createdBy: user,
      })
      .returning();
    if (!png) throw new Error("insert failed");
    expect(await sanitizeSvgAsset(deps(), png.id)).toEqual({
      status: "skipped",
      reason: "not-svg",
    });
  });

  it("processes jobs from the sanitization queue", async () => {
    const asset = await pendingSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}"/>`,
    );
    const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    await redis.flushdb();
    const worker = createAssetWorker({
      queue: QUEUE_NAMES.assetSanitizeSvg,
      connection: redis,
      handle: ({ assetId }) => sanitizeSvgAsset(deps(), assetId),
      concurrency: 1,
      log: () => undefined,
    });
    const queue = new Queue(QUEUE_NAMES.assetSanitizeSvg, { connection: new Redis(redisUrl) });
    try {
      await queue.add(
        QUEUE_NAMES.assetSanitizeSvg,
        { assetId: asset.id },
        { ...ASSET_JOB_OPTIONS, jobId: assetJobId(QUEUE_NAMES.assetSanitizeSvg, asset.id) },
      );
      const deadline = Date.now() + 15_000;
      while ((await reload(asset.id)).status === "pending") {
        if (Date.now() > deadline) throw new Error("job not processed");
        await new Promise((r) => setTimeout(r, 50));
      }
      const ready = await reload(asset.id);
      keys.push(ready.storageKey);
      expect(ready.status).toBe("ready");
    } finally {
      await stopWorker(worker, 5000);
      await queue.close();
      await redis.flushdb();
      redis.disconnect();
    }
  });
});
