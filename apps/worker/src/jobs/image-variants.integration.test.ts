import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { assets, createDb, users, workspaces, type Db } from "@virta/schema/db";
import {
  ASSET_VARIANTS,
  assetStorageKey,
  assetVariantKey,
  ObjectStorage,
  storageEnvShape,
} from "@virta/schema/storage";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { generateImageVariants } from "./image-variants";
import { readAll } from "./sanitize-svg";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();

const sha256 = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

/** A distinct image of the given size (the noise keeps hashes unique per test run). */
const image = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: Math.floor(Math.random() * 255), b: 40 },
      noise: { type: "gaussian", mean: 128, sigma: 30 },
    },
  });

describe("image variants job", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const user = randomUUID();
  const workspace = randomUUID();
  const keys: string[] = [];
  let db: Db;

  const insertAsset = async (
    bytes: Buffer,
    mime: string,
    size?: { width: number | null; height: number | null },
  ) => {
    const hash = sha256(bytes);
    const storageKey = assetStorageKey(workspace, hash);
    await storage.put(storageKey, bytes, mime);
    keys.push(storageKey, ...ASSET_VARIANTS.map((v) => assetVariantKey(workspace, hash, v)));
    const [row] = await db
      .insert(assets)
      .values({
        workspaceId: workspace,
        kind: "image",
        name: "image",
        mime,
        size: bytes.length,
        sha256: hash,
        storageKey,
        createdBy: user,
        ...size,
      })
      .returning();
    if (!row) throw new Error("insert failed");
    return row;
  };

  const variant = async (hash: string, name: (typeof ASSET_VARIANTS)[number]) => {
    const key = assetVariantKey(workspace, hash, name);
    const body = await storage.get(key);
    if (!body) throw new Error(`variant ${name} missing`);
    const bytes = await readAll(body);
    return {
      head: await storage.head(key),
      metadata: await sharp(bytes, { animated: true }).metadata(),
    };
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

  it("renders 256, 1024 and WebP variants of a large PNG and records its size", async () => {
    const png = await image(3000, 2000).png({ compressionLevel: 1 }).toBuffer();
    const asset = await insertAsset(png, "image/png");

    expect(await generateImageVariants({ db, storage }, asset.id)).toEqual({
      status: "processed",
      written: ["256", "1024", "webp"],
      skipped: [],
      width: 3000,
      height: 2000,
    });

    const small = await variant(asset.sha256, "256");
    expect([small.metadata.format, small.metadata.width, small.metadata.height]).toEqual([
      "png",
      256,
      171,
    ]);
    expect(small.head?.mime).toBe("image/png");
    const medium = await variant(asset.sha256, "1024");
    expect([medium.metadata.format, medium.metadata.width, medium.metadata.height]).toEqual([
      "png",
      1024,
      683,
    ]);
    const webp = await variant(asset.sha256, "webp");
    expect([webp.metadata.format, webp.metadata.width, webp.metadata.height]).toEqual([
      "webp",
      3000,
      2000,
    ]);
    expect(webp.head?.mime).toBe("image/webp");

    const [row] = await db.select().from(assets).where(eq(assets.id, asset.id));
    expect([row?.width, row?.height]).toEqual([3000, 2000]);

    // Delivered again: nothing to do.
    expect(await generateImageVariants({ db, storage }, asset.id)).toEqual({
      status: "skipped",
      reason: "up-to-date",
    });
  });

  it("never upscales, keeps given dimensions and completes a partial run", async () => {
    const jpeg = await image(120, 80).jpeg().toBuffer();
    const asset = await insertAsset(jpeg, "image/jpeg", { width: 12, height: 8 });
    const half = await insertAsset(await image(120, 80).jpeg().toBuffer(), "image/jpeg", {
      width: 12,
      height: null,
    });
    await generateImageVariants({ db, storage }, half.id);
    const [halfRow] = await db.select().from(assets).where(eq(assets.id, half.id));
    expect([halfRow?.width, halfRow?.height]).toEqual([12, 80]);

    await generateImageVariants({ db, storage }, asset.id);
    for (const name of ["256", "1024"] as const) {
      const { metadata } = await variant(asset.sha256, name);
      expect([metadata.format, metadata.width, metadata.height]).toEqual(["jpeg", 120, 80]);
    }
    const [row] = await db.select().from(assets).where(eq(assets.id, asset.id));
    expect([row?.width, row?.height]).toEqual([12, 8]);

    await storage.delete(assetVariantKey(workspace, asset.sha256, "1024"));
    expect(await generateImageVariants({ db, storage }, asset.id)).toMatchObject({
      status: "processed",
      written: ["1024"],
    });
  });

  it("keeps GIF animation and handles AVIF", async () => {
    // Two different frames: identical ones may be merged by the encoder.
    const frames = [await image(600, 300).raw().toBuffer(), await image(600, 300).raw().toBuffer()];
    const gif = await sharp(Buffer.concat(frames), {
      raw: { width: 600, height: 600, channels: 3, pageHeight: 300 },
    })
      .gif()
      .toBuffer();
    const animated = await insertAsset(gif, "image/gif");
    expect(await generateImageVariants({ db, storage }, animated.id)).toMatchObject({
      status: "processed",
      width: 600,
      height: 300,
    });
    const thumb = await variant(animated.sha256, "256");
    expect([
      thumb.metadata.format,
      thumb.metadata.pages,
      thumb.metadata.width,
      thumb.metadata.pageHeight,
    ]).toEqual(["gif", 2, 256, 128]);
    expect((await variant(animated.sha256, "webp")).metadata.pages).toBe(2);

    const avif = await image(1500, 500).avif().toBuffer();
    const heif = await insertAsset(avif, "image/avif");
    expect(await generateImageVariants({ db, storage }, heif.id)).toMatchObject({
      status: "processed",
      width: 1500,
      height: 500,
    });
    const avifThumb = await variant(heif.sha256, "1024");
    expect([avifThumb.metadata.format, avifThumb.metadata.width, avifThumb.head?.mime]).toEqual([
      "heif",
      1024,
      "image/avif",
    ]);
  });

  it("keeps the thumbnails and the size of an image too wide for WebP", async () => {
    const wide = await insertAsset(await image(17_000, 20).png().toBuffer(), "image/png");
    expect(await generateImageVariants({ db, storage }, wide.id)).toEqual({
      status: "processed",
      written: ["256", "1024"],
      skipped: [{ variant: "webp", reason: "output-too-large" }],
      width: 17_000,
      height: 20,
    });
    const [row] = await db.select().from(assets).where(eq(assets.id, wide.id));
    expect([row?.width, row?.height]).toEqual([17_000, 20]);
    expect((await variant(wide.sha256, "1024")).metadata.width).toBe(1024);
  });

  it("skips images over the pixel and frame limits without rendering them", async () => {
    const limits = { maxPixels: 1_000_000, maxFrames: 1, maxTotalPixels: 300_000 };
    const big = await insertAsset(await image(2000, 1000).png().toBuffer(), "image/png");
    expect(await generateImageVariants({ db, storage, limits }, big.id)).toEqual({
      status: "skipped",
      reason: "too-large",
      detail: "frame over 1000000 pixels",
      width: 2000,
      height: 1000,
    });
    const [row] = await db.select().from(assets).where(eq(assets.id, big.id));
    expect([row?.width, row?.height]).toEqual([2000, 1000]);
    expect(await storage.head(assetVariantKey(workspace, big.sha256, "256"))).toBeUndefined();

    const frames = [await image(400, 300).raw().toBuffer(), await image(400, 300).raw().toBuffer()];
    const gif = await sharp(Buffer.concat(frames), {
      raw: { width: 400, height: 600, channels: 3, pageHeight: 300 },
    })
      .gif()
      .toBuffer();
    const animated = await insertAsset(gif, "image/gif");
    expect(await generateImageVariants({ db, storage, limits }, animated.id)).toMatchObject({
      reason: "too-large",
      detail: "more than 1 frames",
    });
    expect(
      await generateImageVariants(
        { db, storage, limits: { ...limits, maxFrames: 10, maxTotalPixels: 200_000 } },
        animated.id,
      ),
    ).toMatchObject({ reason: "too-large", detail: "frames over 200000 pixels in total" });
  });

  it("reports a source whose header reads but whose pixels do not decode as undecodable", async () => {
    const png = await image(300, 300).png().toBuffer();
    const truncated = await insertAsset(png.subarray(0, Math.floor(png.length / 2)), "image/png");
    expect(await generateImageVariants({ db, storage }, truncated.id)).toEqual({
      status: "skipped",
      reason: "undecodable",
    });
    expect(await storage.head(assetVariantKey(workspace, truncated.sha256, "256"))).toBeUndefined();
  });

  it("skips SVG, missing assets and bytes that do not decode as their type", async () => {
    const svg = await insertAsset(
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}"/>`),
      "image/svg+xml",
    );
    expect(await generateImageVariants({ db, storage }, svg.id)).toEqual({
      status: "skipped",
      reason: "not-raster",
    });
    expect(await generateImageVariants({ db, storage }, randomUUID())).toEqual({
      status: "skipped",
      reason: "asset-missing",
    });
    const broken = await insertAsset(
      Buffer.from(`\x89PNG\r\n\x1a\n${randomUUID()}`, "latin1"),
      "image/png",
    );
    expect(await generateImageVariants({ db, storage }, broken.id)).toEqual({
      status: "skipped",
      reason: "undecodable",
    });
    const mislabeled = await insertAsset(await image(10, 10).jpeg().toBuffer(), "image/png");
    expect(await generateImageVariants({ db, storage }, mislabeled.id)).toEqual({
      status: "skipped",
      reason: "undecodable",
    });
  });
});
