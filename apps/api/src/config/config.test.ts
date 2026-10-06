import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config";

const valid = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x" };

describe("loadConfig", () => {
  it("applies defaults", () => {
    expect(loadConfig(valid)).toMatchObject({ API_PORT: 3101, LOG_LEVEL: "info" });
  });

  it("coerces the port", () => {
    expect(loadConfig({ ...valid, API_PORT: "4000" }).API_PORT).toBe(4000);
  });

  it("names every missing variable", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL: is required but not set/);
    expect(() => loadConfig({})).toThrow(/REDIS_URL: is required but not set/);
  });

  it("rejects an invalid value", () => {
    expect(() => loadConfig({ ...valid, API_PORT: "abc" })).toThrow(/API_PORT/);
  });
});

describe("startup", () => {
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
  });
});
