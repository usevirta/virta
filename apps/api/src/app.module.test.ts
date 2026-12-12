import "reflect-metadata";
import { Body, Controller, Get, Post, type INestApplication } from "@nestjs/common";
import { WsAdapter } from "@nestjs/platform-ws";
import { Test } from "@nestjs/testing";
import { LockedError } from "@virta/schema/errors";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AppModule } from "./app.module";
import { Public } from "./auth/public.decorator";
import { ZodValidationPipe } from "./common/zod-validation.pipe";
import { CONFIG } from "./config/config";
import { DB } from "./db/db.module";
import { REDIS } from "./redis/redis.module";

const CreateThing = z.object({ name: z.string().min(1), tags: z.array(z.string()).default([]) });

@Public()
@Controller("things")
class ThingsController {
  @Post()
  create(@Body(new ZodValidationPipe(CreateThing)) body: z.infer<typeof CreateThing>) {
    return body;
  }

  @Get("locked")
  locked() {
    throw new LockedError("user-1", "2026-10-06T10:00:00Z");
  }

  @Get("boom")
  boom() {
    throw new Error("secret connection string postgres://user:pw@host");
  }
}

let app: INestApplication;
let base: string;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: [ThingsController],
  })
    .overrideProvider(CONFIG)
    .useValue({
      API_PORT: 0,
      DATABASE_URL: "x",
      REDIS_URL: "x",
      LOG_LEVEL: "error",
      NODE_ENV: "test",
      WEB_URL: "http://localhost:5180",
      API_URL: "http://localhost:3101",
      MCP_URL: "http://localhost:3103",
    })
    .overrideProvider(DB)
    .useValue({})
    .overrideProvider(REDIS)
    .useValue({})
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  app.useWebSocketAdapter(new WsAdapter(app));
  await app.listen(0, "127.0.0.1");
  base = await app.getUrl();
});

afterAll(async () => {
  await app.close();
});

const post = (body: unknown) =>
  fetch(`${base}/things`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("error handling", () => {
  it("returns 400 validation with zod issue paths for an invalid body", async () => {
    const res = await post({ name: "", tags: [1] });
    expect(res.status).toBe(400);
    const { error } = (await res.json()) as {
      error: { code: string; details: { issues: { path: (string | number)[] }[] } };
    };
    expect(error.code).toBe("validation");
    expect(error.details.issues.map((i) => i.path)).toEqual([["name"], ["tags", 0]]);
  });

  it("accepts a valid body and returns the parsed value", async () => {
    const res = await post({ name: "a" });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ name: "a", tags: [] });
  });

  it("maps malformed JSON to validation", async () => {
    const res = await fetch(`${base}/things`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{nope",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("validation");
  });

  it("maps domain errors with details", async () => {
    const res = await fetch(`${base}/things/locked`);
    expect(res.status).toBe(423);
    expect(await res.json()).toMatchObject({
      error: { code: "locked", details: { holder: "user-1", since: "2026-10-06T10:00:00Z" } },
    });
  });

  it("maps unknown routes to not_found", async () => {
    const res = await fetch(`${base}/nope`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });

  it("maps unknown errors to internal without leaking details", async () => {
    const res = await fetch(`${base}/things/boom`);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: { code: "internal", message: "Internal server error" },
    });
    expect(text).not.toContain("postgres://");
  });

  it("echoes a request id", async () => {
    const res = await fetch(`${base}/nope`, { headers: { "x-request-id": "abc-123" } });
    expect(res.headers.get("x-request-id")).toBe("abc-123");
    expect((await fetch(`${base}/nope`)).headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("ZodValidationPipe", () => {
  it("parses with the explicit schema and throws a validation error otherwise", () => {
    const pipe = new ZodValidationPipe(CreateThing);
    expect(pipe.transform({ name: "x" })).toEqual({ name: "x", tags: [] });
    expect(() => pipe.transform({})).toThrow();
  });
});
