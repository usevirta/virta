import { expect, it } from "vitest";
import { loadConfig } from "./config";

const env = {
  DATABASE_URL: "postgres://localhost/test",
  REDIS_URL: "redis://localhost",
  WEB_URL: "http://localhost",
  SMTP_HOST: "localhost",
  SMTP_FROM: "test@example.com",
  S3_ENDPOINT: "http://localhost",
  S3_REGION: "local",
  S3_ACCESS_KEY_ID: "test",
  S3_SECRET_ACCESS_KEY: "test",
  S3_BUCKET: "test",
};

it("enables external frame requests by default and allows disabling them", () => {
  expect(loadConfig(env).RENDER_EXTERNAL_FRAMES).toBe(true);
  expect(loadConfig({ ...env, RENDER_EXTERNAL_FRAMES: "false" }).RENDER_EXTERNAL_FRAMES).toBe(
    false,
  );
});

it("accepts workers with or without GitHub App settings", () => {
  expect(loadConfig(env).GITHUB_APP_ID).toBeUndefined();
  const github = {
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: "pem",
    GITHUB_API_URL: "https://api.github.com",
  };
  expect(loadConfig({ ...env, ...github })).toMatchObject(github);
});

it("retains exports for seven days by default and accepts a custom duration", () => {
  expect(loadConfig(env).EXPORT_RETENTION_DAYS).toBe(7);
  expect(loadConfig({ ...env, EXPORT_RETENTION_DAYS: "14" }).EXPORT_RETENTION_DAYS).toBe(14);
});

it.each([
  ["EXPORT_RETENTION_DAYS", "0"],
  ["EXPORT_RETENTION_DAYS", "-1"],
  ["EXPORT_RETENTION_DAYS", "1.5"],
  ["EXPORT_RETENTION_DAYS", "invalid"],
  ["GITHUB_APP_ID", "0"],
  ["GITHUB_APP_PRIVATE_KEY", " "],
  ["GITHUB_API_URL", "ftp://example.com"],
] as const)("rejects invalid %s", (key, value) => {
  expect(() => loadConfig({ ...env, [key]: value })).toThrow(key);
});
