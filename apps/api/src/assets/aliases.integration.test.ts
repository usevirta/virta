import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import { createDb, docs, libraries, type Db } from "@virta/schema/db";
import { PROJECT_EVENTS_CHANNEL, parseProjectEventEnvelope } from "@virta/schema/project-events";
import {
  assetStorageKey,
  assetUploadKey,
  ObjectStorage,
  storageEnvShape,
} from "@virta/schema/storage";
import { sql } from "drizzle-orm";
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
  url.pathname = "/5";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

const sha256 = (body: Uint8Array | string) => createHash("sha256").update(body).digest("hex");
const pngBytes = () => Buffer.from(`\x89PNG\r\n\x1a\n${randomUUID()}`, "latin1");
const svgBytes = () =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}"/>`);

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

describe("asset aliases", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const subscriber = new Redis(redisUrl);
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const keys = new Set<string>();
  /** Project events received, per project (pub/sub is shared by every Redis database). */
  const events = new Map<string, string[][]>();
  let db: Db;
  let app: NestExpressApplication;
  let base: string;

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

  /** Waits for the next project event of `projectId` and returns the aliases it names. */
  const nextEvent = async (projectId: string, seen: number) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const received = events.get(projectId) ?? [];
      if (received.length > seen) return received[seen];
      await delay(20);
    }
    throw new Error("No project event");
  };

  const aliases = (cookie: string, projectId: string) =>
    call(cookie, "GET", `/projects/${projectId}/asset-aliases`);

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();
    subscriber.on("message", (channel: string, message: string) => {
      if (channel !== PROJECT_EVENTS_CHANNEL) return;
      const envelope = parseProjectEventEnvelope(message);
      if (envelope?.event.type !== "asset_aliases") return;
      const list = events.get(envelope.projectId) ?? [];
      list.push(envelope.event.aliases);
      events.set(envelope.projectId, list);
    });
    await subscriber.subscribe(PROJECT_EVENTS_CHANNEL);

    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      ASSET_OUTBOX_SWEEP_INTERVAL_MS: "0",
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
    await app.close();
    for (const key of keys) await storage.delete(key);
    storage.close();
    await db.$client.end();
    subscriber.disconnect();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("creates, lists, renames, repoints and deletes aliases, emitting a project event each time", async () => {
    const { owner, viewer, workspaceId, projectId } = await setup();
    const first = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const second = await upload(owner.cookie, workspaceId, projectId, pngBytes());

    const created = await call(owner.cookie, "POST", `/projects/${projectId}/asset-aliases`, {
      alias: "logo",
      assetId: first,
    });
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ alias: "logo", assetId: first });
    expect(await nextEvent(projectId, 0)).toEqual(["logo"]);
    expect(await sign(viewer.cookie, projectId, { aliases: ["logo"] })).toMatchObject({
      aliases: { logo: { status: "ready", assetId: first } },
    });

    // "Replace file": a new asset, then the alias is repointed at it.
    const repointed = await call(
      owner.cookie,
      "PATCH",
      `/projects/${projectId}/asset-aliases/logo`,
      {
        assetId: second,
      },
    );
    expect(repointed.status).toBe(200);
    expect(await repointed.json()).toEqual({ alias: "logo", assetId: second });
    expect(await nextEvent(projectId, 1)).toEqual(["logo"]);
    expect(await sign(viewer.cookie, projectId, { aliases: ["logo"] })).toMatchObject({
      aliases: { logo: { status: "ready", assetId: second } },
    });

    const renamed = await call(owner.cookie, "PATCH", `/projects/${projectId}/asset-aliases/logo`, {
      alias: "brand-mark",
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ alias: "brand-mark", assetId: second });
    expect(await nextEvent(projectId, 2)).toEqual(["logo", "brand-mark"]);
    const listed = await aliases(viewer.cookie, projectId);
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([{ alias: "brand-mark", assetId: second }]);
    expect(await sign(viewer.cookie, projectId, { aliases: ["logo"] })).toEqual({
      ids: {},
      aliases: { logo: { status: "not_found" } },
    });

    const deleted = await call(
      owner.cookie,
      "DELETE",
      `/projects/${projectId}/asset-aliases/brand-mark`,
    );
    expect(deleted.status).toBe(204);
    expect(await nextEvent(projectId, 3)).toEqual(["brand-mark"]);
    expect(await (await aliases(owner.cookie, projectId)).json()).toEqual([]);
    const missing = await call(
      owner.cookie,
      "DELETE",
      `/projects/${projectId}/asset-aliases/brand-mark`,
    );
    expect(missing.status).toBe(404);
    expect(events.get(projectId)).toHaveLength(4);
  });

  it("refuses a name already used in the project with conflict, but not in another project", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const assetId = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const create = (alias: string, project = projectId) =>
      call(owner.cookie, "POST", `/projects/${project}/asset-aliases`, { alias, assetId });
    expect((await create("logo")).status).toBe(201);
    expect((await create("logo-dark")).status).toBe(201);

    const duplicate = await create("logo");
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as { error: { code: string } }).error.code).toBe("conflict");
    const rename = await call(
      owner.cookie,
      "PATCH",
      `/projects/${projectId}/asset-aliases/logo-dark`,
      {
        alias: "logo",
      },
    );
    expect(rename.status).toBe(409);
    expect(((await rename.json()) as { error: { code: string } }).error.code).toBe("conflict");
    expect(await (await aliases(owner.cookie, projectId)).json()).toEqual([
      { alias: "logo", assetId },
      { alias: "logo-dark", assetId },
    ]);

    // Names are per project: another project of the workspace may use the same one.
    const other = await call(owner.cookie, "POST", `/workspaces/${workspaceId}/projects`, {
      name: "Other",
    });
    const otherId = ((await other.json()) as { id: string }).id;
    expect((await create("logo", otherId)).status).toBe(201);
  });

  it("gives a name to exactly one of several concurrent creations", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const assetId = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        call(owner.cookie, "POST", `/projects/${projectId}/asset-aliases`, {
          alias: "hero",
          assetId,
        }),
      ),
    );
    expect(responses.map((res) => res.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await (await aliases(owner.cookie, projectId)).json()).toEqual([
      { alias: "hero", assetId },
    ]);
  });

  it("validates alias names and bodies", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const assetId = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const path = `/projects/${projectId}/asset-aliases`;
    for (const alias of ["", "with space", "@logo", "a/b", "x".repeat(129)]) {
      const res = await call(owner.cookie, "POST", path, { alias, assetId });
      expect(res.status).toBe(400);
    }
    expect(
      (await call(owner.cookie, "POST", path, { alias: "logo", assetId: "nope" })).status,
    ).toBe(400);
    expect((await call(owner.cookie, "POST", path, { alias: "logo", assetId, x: 1 })).status).toBe(
      400,
    );
    expect((await call(owner.cookie, "POST", path, { alias: "logo", assetId })).status).toBe(201);
    expect((await call(owner.cookie, "PATCH", `${path}/logo`, {})).status).toBe(400);
    expect((await call(owner.cookie, "PATCH", `${path}/missing`, { alias: "x" })).status).toBe(404);
  });

  it("lets viewers list but only editors change aliases", async () => {
    const { owner, viewer, workspaceId, projectId } = await setup();
    const outsider = await signIn();
    const assetId = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const path = `/projects/${projectId}/asset-aliases`;
    expect((await call(undefined, "GET", path)).status).toBe(401);
    expect((await call(outsider.cookie, "GET", path)).status).toBe(403);
    expect((await call(viewer.cookie, "GET", path)).status).toBe(200);
    expect((await call(viewer.cookie, "POST", path, { alias: "logo", assetId })).status).toBe(403);
    expect((await call(owner.cookie, "POST", path, { alias: "logo", assetId })).status).toBe(201);
    expect((await call(viewer.cookie, "PATCH", `${path}/logo`, { alias: "x" })).status).toBe(403);
    expect((await call(viewer.cookie, "DELETE", `${path}/logo`)).status).toBe(403);
    expect(await (await aliases(viewer.cookie, projectId)).json()).toEqual([
      { alias: "logo", assetId },
    ]);
  });

  it("points an alias only at assets the editor could reference by id", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const path = `/projects/${projectId}/asset-aliases`;

    // An asset of another workspace, and an id that does not exist, are refused alike.
    const elsewhere = await setup();
    const foreign = await upload(
      elsewhere.owner.cookie,
      elsewhere.workspaceId,
      elsewhere.projectId,
      pngBytes(),
    );
    for (const assetId of [foreign, randomUUID()]) {
      const res = await call(owner.cookie, "POST", path, { alias: "logo", assetId });
      expect(res.status).toBe(403);
    }

    // A workspace library the project does not link: members of the workspace can view it, a
    // guest editor of the project cannot, so the guest may not alias it (viewers would then
    // resolve an asset the guest could not read).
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
    const shared = await upload(owner.cookie, workspaceId, { libraryId }, pngBytes());
    const own = await upload(owner.cookie, workspaceId, projectId, pngBytes());
    const guest = await signIn();
    const invited = await call(owner.cookie, "POST", `/projects/${projectId}/guests`, {
      email: guest.email,
      permission: "edit",
    });
    expect(invited.status).toBe(201);
    expect(
      (await call(guest.cookie, "POST", path, { alias: "brand", assetId: shared })).status,
    ).toBe(403);
    expect((await call(guest.cookie, "POST", path, { alias: "own", assetId: own })).status).toBe(
      201,
    );
    expect((await call(guest.cookie, "PATCH", `${path}/own`, { assetId: shared })).status).toBe(
      403,
    );
    expect(
      (await call(owner.cookie, "POST", path, { alias: "brand", assetId: shared })).status,
    ).toBe(201);
    expect(await (await aliases(guest.cookie, projectId)).json()).toEqual([
      { alias: "brand", assetId: shared },
      { alias: "own", assetId: own },
    ]);
  });

  it("refuses rejected assets and accepts pending ones", async () => {
    const { owner, workspaceId, projectId } = await setup();
    const path = `/projects/${projectId}/asset-aliases`;
    const svg = await upload(owner.cookie, workspaceId, projectId, svgBytes(), "image/svg+xml");
    expect(
      (await call(owner.cookie, "POST", path, { alias: "pending", assetId: svg })).status,
    ).toBe(201);
    await db.execute(sql`update assets set status = 'rejected' where id = ${svg}`);
    expect(
      (await call(owner.cookie, "POST", path, { alias: "rejected", assetId: svg })).status,
    ).toBe(404);
  });
});
