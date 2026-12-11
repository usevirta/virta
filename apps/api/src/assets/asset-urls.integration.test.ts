import "reflect-metadata";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import {
  assetAliases,
  createDb,
  docs,
  libraries,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import {
  assetStorageKey,
  assetUploadKey,
  ObjectStorage,
  storageEnvShape,
} from "@virta/schema/storage";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import type { AssetUrlsDto } from "./asset-urls.service";
import type { NestExpressApplication } from "@nestjs/platform-express";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const adminUrl = process.env["DATABASE_URL"] ?? "";
const dbName = `virta_test_${randomUUID().replaceAll("-", "")}`;
const testUrl = (() => {
  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  return url.toString();
})();
const redisUrl = (() => {
  const url = new URL(process.env["REDIS_URL"] ?? "");
  url.pathname = "/6";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;
const SECRET = "asset-urls-integration-test-signing-secret";

const sha256 = (body: Uint8Array | string) => createHash("sha256").update(body).digest("hex");
const pngBytes = () => Buffer.from(`\x89PNG\r\n\x1a\n${randomUUID()}`, "latin1");
const svgBytes = () =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}"/>`);

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

async function readMailText(to: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const query = new URLSearchParams({ query: `to:"${to}"` });
    const res = await fetch(`${mailApi}/search?${query.toString()}`);
    const body = (await res.json()) as { messages: { ID: string }[] };
    const newest = body.messages[0];
    if (newest) {
      return ((await (await fetch(`${mailApi}/message/${newest.ID}`)).json()) as { Text: string })
        .Text;
    }
    await delay(100);
  }
  throw new Error(`No email for ${to}`);
}

type Ticket =
  | { uploadId: string; status: "exists" }
  | {
      uploadId: string;
      status: "upload";
      upload: { url: string; headers: Record<string, string> };
    };

describe("signed asset URLs", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const keys = new Set<string>();
  let db: Db;
  let app: NestExpressApplication;
  let base: string;
  let renderOrigin: ChildProcess;
  let renderBase: string;

  const call = (cookie: string | undefined, method: string, path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const signIn = async () => {
    const address = `user-${randomUUID()}@example.com`;
    const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.6`;
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ email: address }),
    });
    expect(res.status).toBe(202);
    const link = /(https?:\/\/\S+\/auth\/magic-link\/verify\?token=[\w-]+)/.exec(
      await readMailText(address),
    )?.[1];
    const url = new URL(link ?? "");
    const verified = await fetch(`${base}${url.pathname}${url.search}`, { redirect: "manual" });
    const header = verified.headers.getSetCookie().find((c) => c.startsWith("virta_session="));
    if (!header) throw new Error("No session cookie");
    return { cookie: header.split(";")[0] ?? "", email: address };
  };

  /** A workspace of its own, with a project and a viewer. */
  const setup = async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const workspace = (await (
      await call(owner.cookie, "POST", "/workspaces", { name: "Studio" })
    ).json()) as { id: string };
    const member = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/members`, {
      email: viewer.email,
      role: "viewer",
    });
    expect(member.status).toBe(201);
    const project = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
      name: "Landing",
    });
    expect(project.status).toBe(201);
    return {
      owner,
      viewer,
      workspaceId: workspace.id,
      projectId: ((await project.json()) as { id: string }).id,
    };
  };

  const upload = async (
    cookie: string,
    workspaceId: string,
    owner: string | { libraryId: string },
    bytes: Buffer,
    mime = "image/png",
  ) => {
    const res = await call(cookie, "POST", "/assets/upload-requests", {
      ...(typeof owner === "string" ? { projectId: owner } : owner),
      name: mime === "image/png" ? "logo.png" : "logo.svg",
      mime,
      kind: "image",
      size: bytes.length,
      sha256: sha256(bytes),
    });
    expect(res.status).toBe(200);
    const ticket = (await res.json()) as Ticket;
    keys.add(assetUploadKey(workspaceId, ticket.uploadId));
    keys.add(assetStorageKey(workspaceId, sha256(bytes)));
    if (ticket.status === "upload") {
      const put = await fetch(ticket.upload.url, {
        method: "PUT",
        headers: ticket.upload.headers,
        body: bytes,
      });
      expect(put.status).toBe(200);
    }
    const confirmed = await call(cookie, "POST", "/assets/confirm", { uploadId: ticket.uploadId });
    expect(confirmed.status).toBe(201);
    return ((await confirmed.json()) as { id: string }).id;
  };

  const sign = async (cookie: string, projectId: string, body: unknown) => {
    const res = await call(cookie, "POST", `/projects/${projectId}/asset-urls`, body);
    expect(res.status).toBe(200);
    return (await res.json()) as AssetUrlsDto;
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();

    const port = await freePort();
    renderBase = `http://127.0.0.1:${port}`;
    renderOrigin = spawn(
      resolve(root, "node_modules/.bin/tsx"),
      [resolve(root, "apps/render-origin/src/main.ts")],
      {
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_URL: testUrl,
          RENDER_ORIGIN_PORT: String(port),
          RENDER_SIGNING_KEY_ID: "k1",
          RENDER_SIGNING_SECRET: SECRET,
        },
        stdio: "ignore",
      },
    );
    for (let attempt = 0; ; attempt++) {
      const healthy = await fetch(`${renderBase}/health`).then(
        (res) => res.ok,
        () => false,
      );
      if (healthy) break;
      if (attempt > 200) throw new Error("The render origin did not start");
      await delay(100);
    }

    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      ASSET_OUTBOX_SWEEP_INTERVAL_MS: "0",
      RENDER_ORIGIN_URL: renderBase,
      RENDER_SIGNING_KEY_ID: "k1",
      RENDER_SIGNING_SECRET: SECRET,
      ASSET_URL_TTL_SECONDS: "3600",
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CONFIG)
      .useValue(config)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttp(app, config);
    await app.listen(0, "127.0.0.1");
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    renderOrigin.kill("SIGTERM");
    await app.close();
    for (const key of keys) await storage.delete(key);
    storage.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("requires authentication and view rights on the project", async () => {
    const { projectId } = await setup();
    const outsider = await signIn();
    expect((await call(undefined, "POST", `/projects/${projectId}/asset-urls`, {})).status).toBe(
      401,
    );
    const res = await call(outsider.cookie, "POST", `/projects/${projectId}/asset-urls`, {
      ids: [randomUUID()],
    });
    expect(res.status).toBe(403);
  });

  it("signs ids and aliases; fetching through the render origin returns the file", async () => {
    const { owner, viewer, workspaceId, projectId } = await setup();
    const bytes = pngBytes();
    const assetId = await upload(owner.cookie, workspaceId, projectId, bytes);
    await db.insert(assetAliases).values({ projectId, alias: "logo", assetId });

    const result = await sign(viewer.cookie, projectId, { ids: [assetId], aliases: ["logo"] });
    const entry = result.ids[assetId];
    if (entry?.status !== "ready") throw new Error(`Expected a ready entry: ${entry?.status}`);
    expect(entry).toMatchObject({ assetId, mime: "image/png" });
    expect(entry.url.startsWith(`${renderBase}/a/${assetId}?`)).toBe(true);
    expect(result.aliases["logo"]).toEqual(entry);

    const res = await fetch(entry.url, { headers: { origin: "null" } });
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("finds ids however they are cased, answering under the spelling asked for", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const assetId = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const upper = assetId.toUpperCase();
    const result = await sign(owner.cookie, projectId, { ids: [upper] });
    expect(Object.keys(result.ids)).toEqual([upper]);
    expect(result.ids[upper]).toMatchObject({ status: "ready", assetId });
  });

  it("expires on a whole hour, so signing again returns the same URL", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const assetId = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const first = (await sign(owner.cookie, projectId, { ids: [assetId] })).ids[assetId];
    const second = (await sign(owner.cookie, projectId, { ids: [assetId] })).ids[assetId];
    if (first?.status !== "ready") throw new Error("Expected a ready entry");
    const expiresAt = Date.parse(first.expiresAt);
    expect(expiresAt % 3_600_000).toBe(0);
    expect(expiresAt - Date.now()).toBeGreaterThanOrEqual(3_590_000);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(7_200_000);
    expect(second).toEqual(first);
  });

  it("signs a variant for its rendition only; the original stands in until it is rendered", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const bytes = pngBytes();
    const assetId = await upload(owner.cookie, workspaceId, projectId, bytes);
    const entry = (await sign(owner.cookie, projectId, { ids: [assetId], variant: "256" })).ids[
      assetId
    ];
    if (entry?.status !== "ready") throw new Error("Expected a ready entry");
    const url = new URL(entry.url);
    expect(url.pathname).toBe(`/a/${assetId}/256`);
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");

    url.pathname = `/a/${assetId}/1024`;
    expect((await fetch(url)).status).toBe(403);
    url.pathname = `/a/${assetId}`;
    expect((await fetch(url)).status).toBe(403);
  });

  it("reports other workspaces, unknown references and pending SVGs per entry", async () => {
    const mine = await setup();
    const theirs = await setup();
    const foreign = await upload(
      theirs.owner.cookie,
      theirs.workspaceId,
      theirs.projectId,
      pngBytes(),
    );
    const svg = await upload(
      mine.owner.cookie,
      mine.workspaceId,
      mine.projectId,
      svgBytes(),
      "image/svg+xml",
    );
    const unknown = randomUUID();
    const result = await sign(mine.owner.cookie, mine.projectId, {
      ids: [foreign, svg, unknown],
      aliases: ["missing"],
    });
    expect(result.ids[foreign]).toEqual({ status: "forbidden" });
    expect(result.ids[svg]).toEqual({ status: "pending", assetId: svg });
    // A missing id answers like a foreign one: ids cannot be probed.
    expect(result.ids[unknown]).toEqual({ status: "forbidden" });
    expect(result.aliases["missing"]).toEqual({ status: "not_found" });

    // Even a hand-made URL for the foreign asset under this workspace's signature is refused.
    const own = await upload(mine.owner.cookie, mine.workspaceId, mine.projectId, pngBytes());
    const entry = (await sign(mine.owner.cookie, mine.projectId, { ids: [own] })).ids[own];
    if (entry?.status !== "ready") throw new Error("Expected a ready entry");
    expect((await fetch(entry.url.replace(own, foreign))).status).toBe(403);
  });

  it("signs workspace library assets for a guest only when the project links the library", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const library = async () => {
      const libraryId = randomUUID();
      const [doc] = await db
        .insert(docs)
        .values({ kind: "library", ownerId: libraryId })
        .returning({ id: docs.id });
      if (!doc) throw new Error("No doc");
      await db.insert(libraries).values({
        id: libraryId,
        scope: "workspace",
        workspaceId,
        projectId: null,
        name: "Brand",
        docId: doc.id,
      });
      return libraryId;
    };
    const linkedLibrary = await library();
    const unlinkedLibrary = await library();
    await db.insert(projectLibraryLinks).values({ projectId, libraryId: linkedLibrary });
    const linked = await upload(
      owner.cookie,
      workspaceId,
      { libraryId: linkedLibrary },
      pngBytes(),
    );
    const unlinked = await upload(
      owner.cookie,
      workspaceId,
      { libraryId: unlinkedLibrary },
      pngBytes(),
    );

    const guest = await signIn();
    const invited = await call(owner.cookie, "POST", `/projects/${projectId}/guests`, {
      email: guest.email,
      permission: "view",
    });
    expect(invited.status).toBe(201);
    const forGuest = await sign(guest.cookie, projectId, { ids: [linked, unlinked] });
    expect(forGuest.ids[linked]?.status).toBe("ready");
    expect(forGuest.ids[unlinked]).toEqual({ status: "forbidden" });

    // A workspace member reads the unlinked library anyway: signed through that read check.
    const forOwner = await sign(owner.cookie, projectId, { ids: [unlinked] });
    expect(forOwner.ids[unlinked]?.status).toBe("ready");
  });

  it("keeps an alias named __proto__ as an ordinary entry", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const assetId = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    await db.insert(assetAliases).values({ projectId, alias: "__proto__", assetId });
    const res = await call(owner.cookie, "POST", `/projects/${projectId}/asset-urls`, {
      aliases: ["__proto__", "constructor"],
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain('"__proto__":{"status":"ready"');
    const aliases = (JSON.parse(text) as { aliases: object }).aliases;
    expect(Object.keys(aliases)).toEqual(["__proto__", "constructor"]);
    expect(Object.getOwnPropertyDescriptor(aliases, "__proto__")?.value).toMatchObject({
      status: "ready",
      assetId,
    });
    expect(Object.getOwnPropertyDescriptor(aliases, "constructor")?.value).toEqual({
      status: "not_found",
    });
  });

  it("validates the batch", async () => {
    const { owner, projectId } = await setup();
    const tooMany = Array.from({ length: 201 }, () => randomUUID());
    for (const body of [
      { ids: tooMany },
      { ids: tooMany.slice(0, 150), aliases: tooMany.slice(0, 51).map((_, i) => `a${i}`) },
      { aliases: ["not an alias"] },
      { ids: ["nope"] },
      { ids: [], variant: "2048" },
    ]) {
      const res = await call(owner.cookie, "POST", `/projects/${projectId}/asset-urls`, body);
      expect(res.status).toBe(400);
    }
  });
});
