import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { DEVELOPMENT_SIGNING_SECRET, PUBLISHED_SIGNING_SECRETS } from "@virta/schema/signing";
import { describe, expect, it } from "vitest";
import { apiUrl, ConfigError, loadConfig } from "./config";

const valid = {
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

describe("loadConfig", () => {
  it("applies defaults", () => {
    expect(loadConfig(valid)).toMatchObject({
      API_PORT: 3101,
      LOG_LEVEL: "info",
      TRUST_PROXY: false,
      SMTP_PORT: 587,
      SMTP_SECURE: false,
      SESSION_COOKIE_SECURE: true,
      SESSION_TTL_SECONDS: 2_592_000,
      SESSION_ABSOLUTE_TTL: 7_776_000,
      MAGIC_LINK_TTL_SECONDS: 900,
    });
  });

  it("parses booleans and the trust proxy setting", () => {
    const config = loadConfig({ ...valid, SESSION_COOKIE_SECURE: "false", TRUST_PROXY: "1" });
    expect(config.SESSION_COOKIE_SECURE).toBe(false);
    expect(config.TRUST_PROXY).toBe(1);
    expect(loadConfig({ ...valid, TRUST_PROXY: "loopback" }).TRUST_PROXY).toBe("loopback");
    expect(() => loadConfig({ ...valid, SESSION_COOKIE_SECURE: "maybe" })).toThrow(
      /SESSION_COOKIE_SECURE/,
    );
  });

  it("rejects non-http application URLs", () => {
    expect(() => loadConfig({ ...valid, WEB_URL: "javascript:alert(1)" })).toThrow(/WEB_URL/);
  });

  it("coerces the port", () => {
    expect(loadConfig({ ...valid, API_PORT: "4000" }).API_PORT).toBe(4000);
  });

  it("names every missing variable", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL: is required but not set/);
    expect(() => loadConfig({})).toThrow(/REDIS_URL: is required but not set/);
  });

  it("treats OAuth credentials as optional pairs", () => {
    const none = loadConfig({ ...valid, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" });
    expect(none.GOOGLE_CLIENT_ID).toBeUndefined();
    expect(none.GITHUB_CLIENT_ID).toBeUndefined();
    expect(none.OAUTH_STATE_TTL_SECONDS).toBe(600);
    const google = loadConfig({ ...valid, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" });
    expect(google).toMatchObject({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" });
    expect(() => loadConfig({ ...valid, GITHUB_CLIENT_ID: "id" })).toThrow(
      /GITHUB_CLIENT_SECRET: must be set together with GITHUB_CLIENT_ID/,
    );
  });

  it("rejects an invalid value", () => {
    expect(() => loadConfig({ ...valid, API_PORT: "abc" })).toThrow(/API_PORT/);
  });
});

describe("OIDC configuration", () => {
  const oidc = {
    ...valid,
    OIDC_ISSUER: "https://auth.example.com/application/o/virta/",
    OIDC_CLIENT_ID: "client",
    OIDC_CLIENT_SECRET: "secret",
  };
  it("defaults to email and supports an empty provider in .env", () => {
    expect(
      loadConfig({
        ...valid,
        OIDC_ISSUER: "",
        OIDC_CLIENT_ID: "",
        OIDC_CLIENT_SECRET: "",
        AUTH_MAGIC_LINK: "",
        OIDC_DISPLAY_NAME: " ",
        OIDC_SCOPES: "",
      }),
    ).toMatchObject({
      AUTH_MAGIC_LINK: true,
      OIDC_ISSUER: undefined,
      OIDC_DISPLAY_NAME: "SSO",
      OIDC_SCOPES: "openid email profile",
      OIDC_ALLOWED_DOMAINS: [],
    });
  });
  it("preserves the issuer path and normalizes scopes and exact domains", () => {
    expect(
      loadConfig({
        ...oidc,
        AUTH_MAGIC_LINK: "false",
        OIDC_SCOPES: " openid   email ",
        OIDC_ALLOWED_DOMAINS: "Example.com, corp.example",
      }),
    ).toMatchObject({
      AUTH_MAGIC_LINK: false,
      OIDC_ISSUER: oidc.OIDC_ISSUER,
      OIDC_SCOPES: "openid email",
      OIDC_ALLOWED_DOMAINS: ["example.com", "corp.example"],
    });
  });
  it.each([
    { OIDC_CLIENT_ID: "" },
    { OIDC_CLIENT_SECRET: "" },
    { OIDC_ISSUER: "" },
    { OIDC_ISSUER: "invalid" },
    { OIDC_ISSUER: "http://auth.example.com" },
    { OIDC_ISSUER: "https://auth.example.com/?q=x" },
    { OIDC_SCOPES: "profile email" },
    { OIDC_ALLOWED_DOMAINS: "*.example.com" },
    { AUTH_MAGIC_LINK: "no" },
  ])("rejects incomplete or invalid settings %o", (patch) => {
    expect(() => loadConfig({ ...oidc, ...patch })).toThrow(ConfigError);
  });
  it("prevents disabling the only login method", () => {
    expect(() => loadConfig({ ...valid, AUTH_MAGIC_LINK: "false" })).toThrow(/AUTH_MAGIC_LINK/);
  });
});

describe("asset URL signing settings", () => {
  const secret = "s".repeat(32);
  const production = {
    ...valid,
    NODE_ENV: "production",
    RENDER_ORIGIN_URL: "https://render.example",
    RENDER_SIGNING_SECRET: secret,
  };

  it("falls back to the local render origin, and to the development secret with the opt-in", () => {
    expect(
      loadConfig({ ...valid, RENDER_SIGNING_SECRET: "", VIRTA_DEV_SIGNING_KEY: "1" }),
    ).toMatchObject({
      RENDER_ORIGIN_URL: "http://localhost:3105",
      RENDER_SIGNING_SECRET: DEVELOPMENT_SIGNING_SECRET,
      RENDER_SIGNING_KEY_ID: "k1",
      ASSET_URL_TTL_SECONDS: 86_400,
    });
    expect(loadConfig(production)).toMatchObject({
      RENDER_ORIGIN_URL: "https://render.example",
      RENDER_SIGNING_SECRET: secret,
    });
  });

  it("requires a deployment-specific secret and the render origin URL in production", () => {
    expect(() => loadConfig({ ...production, RENDER_SIGNING_SECRET: "" })).toThrow(
      /RENDER_SIGNING_SECRET: is required: set a deployment-specific secret/,
    );
    expect(() => loadConfig({ ...production, VIRTA_DEV_SIGNING_KEY: "1" })).toThrow(
      /VIRTA_DEV_SIGNING_KEY: must not be set in production/,
    );
    expect(() => loadConfig({ ...production, RENDER_ORIGIN_URL: undefined })).toThrow(
      /RENDER_ORIGIN_URL: must be set in production/,
    );
    const published = PUBLISHED_SIGNING_SECRETS[0];
    let message = "";
    try {
      loadConfig({ ...production, RENDER_SIGNING_SECRET: published });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/RENDER_SIGNING_SECRET: is a published development default/);
    expect(message).not.toContain(published);
  });

  it("fails closed without NODE_ENV: no key, or the published one, without the opt-in", () => {
    expect(() => loadConfig({ ...valid, RENDER_SIGNING_SECRET: undefined })).toThrow(
      /RENDER_SIGNING_SECRET: is required: set a deployment-specific secret \(or VIRTA_DEV_SIGNING_KEY=1/,
    );
    expect(() =>
      loadConfig({ ...valid, RENDER_SIGNING_SECRET: undefined, VIRTA_DEV_SIGNING_KEY: "0" }),
    ).toThrow(/RENDER_SIGNING_SECRET: is required/);
    expect(() =>
      loadConfig({ ...valid, RENDER_SIGNING_SECRET: PUBLISHED_SIGNING_SECRETS[0] }),
    ).toThrow(/RENDER_SIGNING_SECRET: is a published development default/);
  });

  it("rejects weak secrets and lifetimes the render origin would refuse", () => {
    expect(() => loadConfig({ ...valid, RENDER_SIGNING_SECRET: "short" })).toThrow(
      /RENDER_SIGNING_SECRET: must be at least 32 characters/,
    );
    expect(() => loadConfig({ ...valid, ASSET_URL_TTL_SECONDS: String(7 * 86_400) })).toThrow(
      /ASSET_URL_TTL_SECONDS/,
    );
  });
});

describe("startup", () => {
  it("exits non-zero without a signing key, NODE_ENV unset", () => {
    const env: Record<string, string | undefined> = { ...valid, RENDER_SIGNING_SECRET: undefined };
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: resolve(import.meta.dirname, "../.."),
      env: { PATH: process.env["PATH"] ?? "", ...env },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("RENDER_SIGNING_SECRET: is required");
    expect(result.stderr).not.toContain("    at ");
  }, 30_000);

  it("exits non-zero with a readable message when a required variable is missing", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: resolve(import.meta.dirname, "../.."),
      env: { PATH: process.env["PATH"] ?? "" },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("DATABASE_URL: is required but not set");
    expect(result.stderr).not.toContain("    at ");
  }, 30_000);
});

describe("apiUrl", () => {
  it("resolves routes from the host root", () => {
    expect(apiUrl({ API_URL: "http://localhost:3101" }, "/auth/x").toString()).toBe(
      "http://localhost:3101/auth/x",
    );
  });

  it("keeps a path prefix with or without a trailing slash", () => {
    expect(apiUrl({ API_URL: "https://virta.example/api" }, "/auth/x").toString()).toBe(
      "https://virta.example/api/auth/x",
    );
    expect(apiUrl({ API_URL: "https://virta.example/api/" }, "auth/x").toString()).toBe(
      "https://virta.example/api/auth/x",
    );
  });
});
