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

it("accepts workers with or without GitHub App settings", () => {
  expect(loadConfig(env).GITHUB_APP_ID).toBeUndefined();
  const github = {
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: "pem",
    GITHUB_API_URL: "https://api.github.com",
  };
  expect(loadConfig({ ...env, ...github })).toMatchObject(github);
});

it.each([
  ["GITHUB_APP_ID", "0"],
  ["GITHUB_APP_PRIVATE_KEY", " "],
  ["GITHUB_API_URL", "ftp://example.com"],
] as const)("rejects invalid %s", (key, value) => {
  expect(() => loadConfig({ ...env, [key]: value })).toThrow(key);
});
