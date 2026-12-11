import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { DeleteObjectCommand, HeadBucketCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { assets, createDb, users, workspaces, type Db } from "@virta/schema/db";
import { signAssetUrl } from "@virta/schema/signing";
import { assetVariantKey } from "@virta/schema/storage/keys";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AssetCache } from "./cache";
import { loadConfig, type Config } from "./config";
import { bundleIntegrity, RuntimeBundle, runtimeBundleVersion } from "./routes/runtime";
import { createRenderOrigin, type RenderOrigin } from "./server";
import { createAssetVerifier, keyringFromConfig } from "./signing";
import { createDbAssetLookup, createS3Client, createS3ObjectStore } from "./storage";
import type { S3Client } from "@aws-sdk/client-s3";
import type { AddressInfo } from "node:net";

const root = resolve(import.meta.dirname, "../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();

const SECRET = "render-origin-integration-test-signing-secret";
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe("render origin against Postgres and Garage", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const ids = {
    user: randomUUID(),
    workspace: randomUUID(),
    otherWorkspace: randomUUID(),
    asset: randomUUID(),
    foreignAsset: randomUUID(),
    pendingSvg: randomUUID(),
  };
  const sha256 = createHash("sha256").update(PNG).digest("hex");
  const keys: string[] = [];
  let config: Config;
  let db: Db;
  let s3: S3Client;
  let origin: RenderOrigin;
  let base: string;

  async function upload(workspaceId: string, body: Buffer): Promise<string> {
    const key = `ws/${workspaceId}/${createHash("sha256").update(body).digest("hex")}`;
    await s3.send(new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: key, Body: body }));
    keys.push(key);
    return key;
  }

  function signed(assetId: string, workspaceId = ids.workspace, ttlSeconds = 600): string {
    return signAssetUrl({
      baseUrl: base,
      assetId,
      workspaceId,
      key: { kid: config.RENDER_SIGNING_KEY_ID, secret: SECRET },
      ttlSeconds,
    });
  }

  beforeAll(async () => {
    config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: testUrl,
      RENDER_SIGNING_SECRET: SECRET,
    });
    s3 = createS3Client(config);
    await s3.send(new HeadBucketCommand({ Bucket: config.S3_BUCKET })).catch((error: unknown) => {
      throw new Error(`Bucket ${config.S3_BUCKET} is not reachable; run pnpm dev:bootstrap`, {
        cause: error,
      });
    });
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);

    await db.insert(users).values({ id: ids.user, email: `${ids.user}@example.com`, name: "Ada" });
    await db.insert(workspaces).values([
      { id: ids.workspace, name: "Studio", slug: `studio-${ids.workspace}` },
      { id: ids.otherWorkspace, name: "Other", slug: `other-${ids.otherWorkspace}` },
    ]);
    const foreign = Buffer.from(`foreign ${ids.foreignAsset}`);
    const row = { kind: "image" as const, mime: "image/png", createdBy: ids.user };
    await db.insert(assets).values([
      {
        ...row,
        id: ids.asset,
        workspaceId: ids.workspace,
        name: "logo.png",
        size: PNG.length,
        sha256,
        storageKey: await upload(ids.workspace, PNG),
      },
      {
        ...row,
        id: ids.foreignAsset,
        workspaceId: ids.otherWorkspace,
        name: "secret.png",
        size: foreign.length,
        sha256: createHash("sha256").update(foreign).digest("hex"),
        storageKey: await upload(ids.otherWorkspace, foreign),
      },
      {
        ...row,
        id: ids.pendingSvg,
        workspaceId: ids.workspace,
        name: "logo.svg",
        mime: "image/svg+xml",
        size: SVG.length,
        sha256: createHash("sha256").update(SVG).digest("hex"),
        storageKey: await upload(ids.workspace, SVG),
        status: "pending",
      },
    ]);

    origin = createRenderOrigin({
      verify: createAssetVerifier({
        keyring: keyringFromConfig(config),
        maxTtlSeconds: config.RENDER_SIGNING_MAX_TTL_SECONDS,
      }),
      lookup: createDbAssetLookup(db),
      store: createS3ObjectStore(s3, config.S3_BUCKET),
      cache: new AssetCache(config.RENDER_CACHE_MAX_BYTES, config.RENDER_CACHE_MAX_ENTRY_BYTES),
      runtime: new RuntimeBundle(config.RUNTIME_BUNDLE_PATH),
      snapshotEngine: new RuntimeBundle(config.SNAPSHOT_ENGINE_PATH, "Snapshot engine"),
    });
    await new Promise<void>((done) => origin.server.listen(0, "127.0.0.1", done));
    base = `http://127.0.0.1:${(origin.server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    origin.server.close();
    for (const key of keys) {
      await s3.send(new DeleteObjectCommand({ Bucket: config.S3_BUCKET, Key: key }));
    }
    s3.destroy();
    await db.$client.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("returns the object with CORS headers for Origin: null", async () => {
    const res = await fetch(signed(ids.asset), { headers: { origin: "null" } });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toMatch(
      /^public, max-age=\d+, s-maxage=\d+, immutable$/,
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves the second request from the cache", async () => {
    const assetId = ids.asset;
    const first = origin.metrics();
    const res = await fetch(signed(assetId), { headers: { origin: "null" } });
    expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG);
    const second = origin.metrics();
    expect(second.storeFetches).toBe(first.storeFetches);
    expect(second.assetCache.hits).toBe(first.assetCache.hits + 1);
    expect(second.assetCache.entries).toBeGreaterThanOrEqual(1);
  });

  it("serves a rendered variant from its own key, with the variant type", async () => {
    const webp = Buffer.from(`RIFF0000WEBP${ids.asset}`);
    const key = assetVariantKey(ids.workspace, sha256, "webp");
    await s3.send(new PutObjectCommand({ Bucket: config.S3_BUCKET, Key: key, Body: webp }));
    keys.push(key);
    const url = signAssetUrl({
      baseUrl: base,
      assetId: ids.asset,
      variant: "webp",
      workspaceId: ids.workspace,
      key: { kid: config.RENDER_SIGNING_KEY_ID, secret: SECRET },
      ttlSeconds: 600,
    });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("etag")).toBe(`"${sha256}-webp"`);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(webp);
    expect(Buffer.from(await (await fetch(signed(ids.asset))).arrayBuffer())).toEqual(PNG);
  });

  it("refuses invalid and expired signatures with 403", async () => {
    const tampered = new URL(signed(ids.asset));
    tampered.searchParams.set("sig", "A".repeat(43));
    expect((await fetch(tampered)).status).toBe(403);
    expect((await fetch(signed(ids.asset, ids.workspace, -10))).status).toBe(403);
    expect((await fetch(`${base}/a/${ids.asset}`)).status).toBe(403);
  });

  it("refuses an SVG until it is sanitized (409), then serves it", async () => {
    const before = origin.metrics().storeFetches;
    const pending = await fetch(signed(ids.pendingSvg));
    expect(pending.status).toBe(409);
    expect(await pending.json()).toMatchObject({ error: { code: "conflict" } });
    expect(origin.metrics().storeFetches).toBe(before);

    await db.update(assets).set({ status: "rejected" }).where(eq(assets.id, ids.pendingSvg));
    expect((await fetch(signed(ids.pendingSvg))).status).toBe(404);

    await db.update(assets).set({ status: "ready" }).where(eq(assets.id, ids.pendingSvg));
    const ready = await fetch(signed(ids.pendingSvg));
    expect(ready.status).toBe(200);
    expect(ready.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("refuses an asset of another workspace with 403", async () => {
    const before = origin.metrics().storeFetches;
    expect((await fetch(signed(ids.foreignAsset))).status).toBe(403);
    expect(origin.metrics().storeFetches).toBe(before);
  });

  it("answers 404 for a validly signed unknown asset", async () => {
    expect((await fetch(signed(randomUUID()))).status).toBe(404);
  });

  it("serves the runtime bundle built from packages/runtime with immutable caching", async () => {
    const bundle = await readFile(config.RUNTIME_BUNDLE_PATH);
    const res = await fetch(`${base}/runtime/${runtimeBundleVersion(bundle)}.js`, {
      headers: { origin: "null" },
    });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bundle);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("serves the built snapshot engine named in the manifest, with its integrity", async () => {
    const engine = await readFile(config.SNAPSHOT_ENGINE_PATH);
    const manifest = (await (await fetch(`${base}/runtime/manifest.json`)).json()) as {
      snapshotEngine: { version: string; url: string; integrity: string };
    };
    expect(manifest.snapshotEngine).toEqual({
      version: runtimeBundleVersion(engine),
      url: `/runtime/snapshot/${runtimeBundleVersion(engine)}.js`,
      integrity: bundleIntegrity(engine),
    });
    const res = await fetch(`${base}${manifest.snapshotEngine.url}`, {
      headers: { origin: "null" },
    });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(engine);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });
});
