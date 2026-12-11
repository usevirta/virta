import "reflect-metadata";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { loadConfig } from "../config/config";
import type { NestExpressApplication } from "@nestjs/platform-express";

let app: NestExpressApplication;
let base: string;

beforeAll(async () => {
  const root = resolve(import.meta.dirname, "../../../..");
  process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
  process.env["LOG_LEVEL"] = "error";
  app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: false });
  // The notifications gateway needs the WebSocket adapter the server entry point installs.
  configureHttp(app, loadConfig());
  app.enableShutdownHooks();
  await app.listen(0, "127.0.0.1");
  base = await app.getUrl();
});

afterAll(async () => {
  await app.close();
});

describe("api /health", () => {
  it("returns 200 with database and redis status", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", db: "up", redis: "up" });
  });
});
