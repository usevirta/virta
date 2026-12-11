import { PUBLISHED_SIGNING_SECRETS } from "@virta/schema/signing";
import { describe, expect, it, vi } from "vitest";
import { ConfigError, loadConfig } from "./config";

const base = {
  DATABASE_URL: "postgres://localhost/virta",
  S3_ENDPOINT: "http://localhost:3910",
  S3_REGION: "garage",
  S3_ACCESS_KEY_ID: "key",
  S3_SECRET_ACCESS_KEY: "secret",
  S3_BUCKET: "virta-assets",
  RENDER_SIGNING_SECRET: "x".repeat(32),
};

describe("render origin config", () => {
  it("applies defaults", () => {
    const config = loadConfig({ ...base, RUNTIME_BUNDLE_PATH: "", SNAPSHOT_ENGINE_PATH: "" });
    expect(config).toMatchObject({
      RENDER_ORIGIN_PORT: 3105,
      RENDER_SIGNING_KEY_ID: "k1",
      RENDER_CACHE_MAX_BYTES: 256 * 1024 * 1024,
    });
    expect(config.RUNTIME_BUNDLE_PATH).toMatch(/packages\/runtime\/dist\/index\.js$/);
    expect(config.SNAPSHOT_ENGINE_PATH).toMatch(/packages\/runtime\/dist\/snapshot\.js$/);
  });

  it("rejects a short secret without echoing it", () => {
    const secret = "short-secret-value";
    let error: unknown;
    try {
      loadConfig({ ...base, RENDER_SIGNING_SECRET: secret });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain("RENDER_SIGNING_SECRET");
    expect((error as Error).message).not.toContain(secret);
  });

  it("requires the previous key id and secret together", () => {
    expect(() => loadConfig({ ...base, RENDER_SIGNING_PREVIOUS_KEY_ID: "k0" })).toThrow(
      /RENDER_SIGNING_PREVIOUS_SECRET/,
    );
    expect(
      loadConfig({
        ...base,
        RENDER_SIGNING_PREVIOUS_KEY_ID: "k0",
        RENDER_SIGNING_PREVIOUS_SECRET: "y".repeat(32),
      }).RENDER_SIGNING_PREVIOUS_KEY_ID,
    ).toBe("k0");
  });

  it("rejects the published development secret in production", () => {
    const [published] = PUBLISHED_SIGNING_SECRETS;
    expect(published).toBeDefined();
    const env = { ...base, NODE_ENV: "production", RENDER_SIGNING_SECRET: published };
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(/RENDER_SIGNING_SECRET: is a published development/);
    expect(() =>
      loadConfig({
        ...base,
        NODE_ENV: "production",
        RENDER_SIGNING_PREVIOUS_KEY_ID: "k0",
        RENDER_SIGNING_PREVIOUS_SECRET: published,
      }),
    ).toThrow(/RENDER_SIGNING_PREVIOUS_SECRET: is a published development/);
  });

  it("requires a long enough signing secret in production", () => {
    const production = { ...base, NODE_ENV: "production" };
    expect(() => loadConfig({ ...production, RENDER_SIGNING_SECRET: undefined })).toThrow(
      /RENDER_SIGNING_SECRET: is required but not set/,
    );
    expect(() => loadConfig({ ...production, RENDER_SIGNING_SECRET: "" })).toThrow(
      /RENDER_SIGNING_SECRET: is required but not set/,
    );
    expect(() => loadConfig({ ...production, RENDER_SIGNING_SECRET: "x".repeat(31) })).toThrow(
      /RENDER_SIGNING_SECRET: must be at least 32 characters/,
    );
    expect(loadConfig(production).RENDER_SIGNING_SECRET).toBe("x".repeat(32));
  });

  it("generates a random per-process secret with a warning outside production", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      const first = loadConfig({ ...base, RENDER_SIGNING_SECRET: "" });
      const second = loadConfig({ ...base, NODE_ENV: "test", RENDER_SIGNING_SECRET: undefined });
      expect(first.RENDER_SIGNING_SECRET).toMatch(/^[0-9a-f]{64}$/);
      expect(second.RENDER_SIGNING_SECRET).toMatch(/^[0-9a-f]{64}$/);
      expect(first.RENDER_SIGNING_SECRET).not.toBe(second.RENDER_SIGNING_SECRET);
      expect(stderr).toHaveBeenCalledTimes(2);
      expect(String(stderr.mock.calls[0]?.[0])).toContain("RENDER_SIGNING_SECRET is not set");
      expect(String(stderr.mock.calls[0]?.[0])).not.toContain(first.RENDER_SIGNING_SECRET);
    } finally {
      stderr.mockRestore();
    }
  });
});
