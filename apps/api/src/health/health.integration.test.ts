import "reflect-metadata";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import type { INestApplication } from "@nestjs/common";

let app: INestApplication;
let base: string;

beforeAll(async () => {
  const root = resolve(import.meta.dirname, "../../../..");
  process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
  process.env["LOG_LEVEL"] = "error";
  app = await NestFactory.create(AppModule, { logger: false });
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
