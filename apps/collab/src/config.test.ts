import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config";

const valid = {
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  WEB_URL: "http://localhost:5180",
};

describe("loadConfig", () => {
  it("applies defaults matching the API session settings", () => {
    expect(loadConfig(valid)).toMatchObject({
      COLLAB_PORT: 3102,
      COLLAB_VERSION_INTERVAL_MS: 1_800_000,
      COLLAB_VERSION_IDLE_GAP_MS: 300_000,
      SESSION_COOKIE_SECURE: true,
      SESSION_TTL_SECONDS: 2_592_000,
      SESSION_ABSOLUTE_TTL: 7_776_000,
      COLLAB_PERSIST_BACKLOG_WARN_THRESHOLD: 10_000,
      COLLAB_PERSIST_DOC_MAX_UPDATES: 50_000,
      COLLAB_PERSIST_DOC_MAX_BYTES: 64 * 1024 * 1024,
      COLLAB_PERSIST_MAX_BYTES: 256 * 1024 * 1024,
      COLLAB_SHUTDOWN_TIMEOUT_MS: 10_000,
      LOCK_SWEEP_INTERVAL_MS: 1000,
      COLLAB_ACCESS_RECHECK_INTERVAL_MS: 60_000,
      COLLAB_ACCESS_RECHECK_MAX_FAILURES: 3,
      COLLAB_ACCESS_DEADLINE_MS: 120_000,
      COLLAB_MAX_MESSAGE_BYTES: 16 * 1024 * 1024,
    });
    expect(loadConfig(valid).COLLAB_SERVICE_TOKEN).toBeUndefined();
  });

  it("treats an empty service token as disabled and rejects a short one", () => {
    expect(loadConfig({ ...valid, COLLAB_SERVICE_TOKEN: "" }).COLLAB_SERVICE_TOKEN).toBeUndefined();
    expect(() => loadConfig({ ...valid, COLLAB_SERVICE_TOKEN: "short" })).toThrow(
      /COLLAB_SERVICE_TOKEN: must be at least 32 characters/,
    );
    const token = "t".repeat(32);
    expect(loadConfig({ ...valid, COLLAB_SERVICE_TOKEN: token }).COLLAB_SERVICE_TOKEN).toBe(token);
  });

  it("keeps the agent credential apart from the service token", () => {
    const token = "t".repeat(32);
    expect(loadConfig({ ...valid, COLLAB_AGENT_TOKEN: "" }).COLLAB_AGENT_TOKEN).toBeUndefined();
    expect(() =>
      loadConfig({ ...valid, COLLAB_SERVICE_TOKEN: token, COLLAB_AGENT_TOKEN: token }),
    ).toThrow(/COLLAB_AGENT_TOKEN: must differ from COLLAB_SERVICE_TOKEN/);
    expect(
      loadConfig({ ...valid, COLLAB_SERVICE_TOKEN: token, COLLAB_AGENT_TOKEN: "a".repeat(32) })
        .COLLAB_AGENT_TOKEN,
    ).toBe("a".repeat(32));
  });

  it("requires the access deadline to exceed the re-check interval", () => {
    expect(() =>
      loadConfig({
        ...valid,
        COLLAB_ACCESS_RECHECK_INTERVAL_MS: "60000",
        COLLAB_ACCESS_DEADLINE_MS: "60000",
      }),
    ).toThrow(/COLLAB_ACCESS_DEADLINE_MS: must exceed COLLAB_ACCESS_RECHECK_INTERVAL_MS/);
  });

  it("names every missing variable", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/DATABASE_URL: is required but not set/);
    expect(() => loadConfig({})).toThrow(/WEB_URL: is required but not set/);
  });
});
