import { QUEUE_NAMES } from "@virta/schema/queues";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config/config";
import { assetJobQueues } from "./asset-jobs.service";
import { ALLOWED_MIMES, isAllowedMime, maxAssetBytes } from "./mime";

const env = {
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  WEB_URL: "http://localhost:5180",
  API_URL: "http://localhost:3101",
  SMTP_HOST: "localhost",
  SMTP_FROM: "Virta <no-reply@virta.localhost>",
  S3_ENDPOINT: "http://localhost:3910",
  S3_REGION: "garage",
  S3_ACCESS_KEY_ID: "key",
  S3_SECRET_ACCESS_KEY: "secret",
  S3_BUCKET: "virta-assets",
  RENDER_SIGNING_SECRET: "k".repeat(32),
};

describe("asset types", () => {
  it("accepts the types of each kind only", () => {
    expect(isAllowedMime("image", "image/png")).toBe(true);
    expect(isAllowedMime("image", "image/svg+xml")).toBe(true);
    expect(isAllowedMime("icon", "image/svg+xml")).toBe(true);
    expect(isAllowedMime("icon", "image/png")).toBe(false);
    expect(isAllowedMime("font", "font/woff2")).toBe(true);
    expect(isAllowedMime("file", "text/html")).toBe(false);
    expect(isAllowedMime("script", "text/javascript")).toBe(true);
    for (const mimes of Object.values(ALLOWED_MIMES)) {
      expect(mimes).not.toContain("text/html");
    }
  });

  it("reads per-kind size limits from configuration", () => {
    const config = loadConfig(env);
    expect(maxAssetBytes(config, "image")).toBe(20 * 1024 * 1024);
    expect(maxAssetBytes(config, "icon")).toBe(1024 * 1024);
    expect(maxAssetBytes(config, "video")).toBe(100 * 1024 * 1024);
    expect(maxAssetBytes(loadConfig({ ...env, ASSET_MAX_BYTES_FONT: "123" }), "font")).toBe(123);
  });

  it("queues variants for raster images and sanitization for SVG", () => {
    expect(assetJobQueues("image/webp")).toEqual([QUEUE_NAMES.assetVariants]);
    expect(assetJobQueues("image/svg+xml")).toEqual([QUEUE_NAMES.assetSanitizeSvg]);
    expect(assetJobQueues("font/woff2")).toEqual([]);
  });
});
