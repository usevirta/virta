import { describe, expect, it } from "vitest";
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
    const config = loadConfig({ ...base, RUNTIME_BUNDLE_PATH: "" });
    expect(config).toMatchObject({
      RENDER_ORIGIN_PORT: 3105,
      RENDER_SIGNING_KEY_ID: "k1",
      RENDER_CACHE_MAX_BYTES: 256 * 1024 * 1024,
    });
    expect(config.RUNTIME_BUNDLE_PATH).toMatch(/packages\/runtime\/dist\/index\.js$/);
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
});
