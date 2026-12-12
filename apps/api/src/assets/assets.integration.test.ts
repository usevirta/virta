import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { Test } from "@nestjs/testing";
import { generateAgentSessionSecret } from "@virta/schema/agent-sessions";
import {
  agentSessions,
  apiTokens,
  assetJobOutbox,
  assets,
  assetUploads,
  createDb,
  docs,
  libraries,
  type Db,
} from "@virta/schema/db";
import { QUEUE_NAMES, assetJobId } from "@virta/schema/queues";
import {
  assetStorageKey,
  assetUploadKey,
  ObjectStorage,
  storageEnvShape,
} from "@virta/schema/storage";
import { Queue, Worker } from "bullmq";
import { eq, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import { AssetJobsService } from "./asset-jobs.service";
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
  url.pathname = "/8";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

const sha256 = (body: Uint8Array | string) => createHash("sha256").update(body).digest("hex");

/** A tiny unique "png": a PNG signature is all the type detection reads. */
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
      upload: { url: string; method: "PUT"; headers: Record<string, string>; expiresAt: string };
    };
type Asset = {
  id: string;
  name: string;
  mime: string;
  sha256: string;
  width: number | null;
  status: string;
};
type ErrorBody = { error: { code: string; details?: { issues: { path: string[] }[] } } };

describe("assets", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const variants = new Queue(QUEUE_NAMES.assetVariants, { connection: redis });
  const sanitize = new Queue(QUEUE_NAMES.assetSanitizeSvg, { connection: redis });
  const keys = new Set<string>();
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

  const errorOf = async (res: Response) => ((await res.json()) as ErrorBody).error;
  const errorCode = async (res: Response) => (await errorOf(res)).code;
  /** Code and first issue path of a validation error. */
  const validationPath = async (res: Response) => {
    const error = await errorOf(res);
    return [error.code, error.details?.issues[0]?.path.join(".")];
  };

  const signIn = async () => {
    const address = `user-${randomUUID()}@example.com`;
    const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.3`;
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
    const cookie = header.split(";")[0] ?? "";
    const profile = (await (await call(cookie, "GET", "/auth/me")).json()) as { id: string };
    return { cookie, id: profile.id, email: address };
  };

  /** Owner creates a workspace with an editor and a viewer, and two projects in it. */
  const setup = async () => {
    const owner = await signIn();
    const editor = await signIn();
    const viewer = await signIn();
    const workspace = (await (
      await call(owner.cookie, "POST", "/workspaces", { name: "Studio" })
    ).json()) as { id: string };
    for (const [member, role] of [
      [editor, "editor"],
      [viewer, "viewer"],
    ] as const) {
      const res = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/members`, {
        email: member.email,
        role,
      });
      expect(res.status).toBe(201);
    }
    const project = async (name: string) => {
      const res = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
        name,
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    };
    return {
      owner,
      editor,
      viewer,
      workspaceId: workspace.id,
      projectId: await project("Landing"),
      otherProjectId: await project("Docs"),
    };
  };

  const file = (bytes: Buffer, extra: Record<string, unknown>) => ({
    name: "logo.png",
    mime: "image/png",
    kind: "image",
    size: bytes.length,
    sha256: sha256(bytes),
    ...extra,
  });

  const requestUpload = async (cookie: string, body: Record<string, unknown>) => {
    const res = await call(cookie, "POST", "/assets/upload-requests", body);
    expect(res.status).toBe(200);
    const ticket = (await res.json()) as Ticket;
    const workspaceId = await workspaceOf(body);
    keys.add(assetUploadKey(workspaceId, ticket.uploadId));
    keys.add(assetStorageKey(workspaceId, String(body["sha256"])));
    return ticket;
  };

  const workspaceOf = async (body: Record<string, unknown>) => {
    const [row] = await db
      .select({ workspaceId: assetUploads.workspaceId })
      .from(assetUploads)
      .where(eq(assetUploads.sha256, String(body["sha256"])))
      .limit(1);
    if (!row) throw new Error("No upload row");
    return row.workspaceId;
  };

  const putTo = (ticket: Ticket, bytes: Buffer) => {
    if (ticket.status !== "upload") throw new Error("Expected an upload ticket");
    return fetch(ticket.upload.url, {
      method: ticket.upload.method,
      headers: ticket.upload.headers,
      body: bytes,
    });
  };

  const confirm = (cookie: string, uploadId: string, extra: Record<string, unknown> = {}) =>
    call(cookie, "POST", "/assets/confirm", { uploadId, ...extra });

  /** Full flow: request, PUT when asked to, confirm. */
  const upload = async (
    cookie: string,
    bytes: Buffer,
    extra: Record<string, unknown>,
    dimensions: Record<string, unknown> = {},
  ) => {
    const ticket = await requestUpload(cookie, file(bytes, extra));
    if (ticket.status === "upload") expect((await putTo(ticket, bytes)).status).toBe(200);
    const res = await confirm(cookie, ticket.uploadId, dimensions);
    expect(res.status).toBe(201);
    return { ticket, asset: (await res.json()) as Asset };
  };

  const rowsOf = (bytes: Buffer) =>
    db
      .select()
      .from(assets)
      .where(eq(assets.sha256, sha256(bytes)));

  const insertLibrary = async (workspaceId: string, projectId: string | null) => {
    const libraryId = randomUUID();
    const [doc] = await db
      .insert(docs)
      .values({ kind: "library", ownerId: libraryId })
      .returning({ id: docs.id });
    if (!doc) throw new Error("No doc");
    await db.insert(libraries).values({
      id: libraryId,
      scope: projectId === null ? "workspace" : "project",
      workspaceId,
      projectId,
      name: "Brand",
      docId: doc.id,
    });
    return libraryId;
  };

  beforeAll(async () => {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    execFileSync("pnpm", ["db:migrate"], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testUrl },
    });
    db = createDb(testUrl);
    await redis.flushdb();
    const config = loadConfig({
      ...process.env,
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      DATABASE_URL: testUrl,
      REDIS_URL: redisUrl,
      TRUST_PROXY: "true",
      SESSION_COOKIE_SECURE: "false",
      ASSET_MAX_BYTES_IMAGE: "4096",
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
  });

  afterAll(async () => {
    await app.close();
    for (const key of keys) await storage.delete(key);
    storage.close();
    await variants.close();
    await sanitize.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("requires authentication", async () => {
    const id = randomUUID();
    expect((await call(undefined, "POST", "/assets/upload-requests", {})).status).toBe(401);
    expect((await call(undefined, "POST", "/assets/confirm", {})).status).toBe(401);
    expect((await call(undefined, "GET", `/assets?projectId=${id}`)).status).toBe(401);
  });

  it("binds signed service uploads and confirmations to the live agent project", async () => {
    const { editor, workspaceId, projectId, otherProjectId } = await setup();
    const tokenId = randomUUID();
    const id = randomUUID();
    const proof = generateAgentSessionSecret();
    await db.insert(apiTokens).values({
      id: tokenId,
      userId: editor.id,
      workspaceId,
      scopes: ["read", "write"],
      name: "Design client",
      hash: randomUUID(),
    });
    await db
      .insert(agentSessions)
      .values({ id, tokenId, projectId, secretHash: proof.hash, clientName: "Design client" });
    const invoke = (path: string, body: unknown, secret = proof.secret) =>
      fetch(base + "/agent-uploads/" + id + "/" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const bytes = pngBytes();
    expect(
      (await invoke("request", file(bytes, { projectId }), generateAgentSessionSecret().secret))
        .status,
    ).toBe(403);
    expect((await invoke("request", file(bytes, { projectId: otherProjectId }))).status).toBe(403);
    const foreign = await requestUpload(editor.cookie, file(bytes, { projectId: otherProjectId }));
    expect((await invoke("confirm", { uploadId: foreign.uploadId })).status).toBe(404);
    const response = await invoke("request", file(bytes, { projectId }));
    expect(response.status).toBe(200);
    const ticket = (await response.json()) as Ticket;
    keys.add(assetUploadKey(workspaceId, ticket.uploadId));
    keys.add(assetStorageKey(workspaceId, sha256(bytes)));
    expect((await putTo(ticket, bytes)).status).toBe(200);
    const confirmed = await invoke("confirm", { uploadId: ticket.uploadId });
    expect(confirmed.status).toBe(201);
    const asset = (await confirmed.json()) as Asset;
    await db
      .update(apiTokens)
      .set({ scopes: ["read"] })
      .where(eq(apiTokens.id, tokenId));
    await db.update(assets).set({ status: "ready" }).where(eq(assets.id, asset.id));
    const signed = await invoke("urls", { ids: [asset.id] });
    expect(signed.status).toBe(200);
    const { ids } = (await signed.json()) as {
      ids: Record<string, { url: string; expiresAt: string }>;
    };
    const link = ids[asset.id];
    if (!link) throw new Error("Missing signed URL");
    const query = new URL(link.url).searchParams;
    expect(query.get("sig")).toBeTruthy();
    expect(Number(query.get("exp")) * 1000).toBe(Date.parse(link.expiresAt));
    expect(Date.parse(link.expiresAt)).toBeGreaterThan(Date.now());
    expect((await invoke("request", file(bytes, { projectId }))).status).toBe(403);
    await db.update(agentSessions).set({ endedAt: new Date() }).where(eq(agentSessions.id, id));
    expect((await invoke("urls", { ids: [asset.id] })).status).toBe(403);
  });
  it("uploads through a presigned PUT to staging, confirms and lists the asset", async () => {
    const { editor, viewer, workspaceId, projectId } = await setup();
    const bytes = pngBytes();
    const { ticket, asset } = await upload(
      editor.cookie,
      bytes,
      { projectId },
      { width: 640, height: 480 },
    );
    expect(ticket.status).toBe("upload");
    if (ticket.status === "upload") {
      expect(new URL(ticket.upload.url).pathname).toContain(
        assetUploadKey(workspaceId, ticket.uploadId),
      );
    }

    const storageKey = assetStorageKey(workspaceId, sha256(bytes));
    const [row] = await db.select().from(assets).where(eq(assets.id, asset.id));
    expect(row).toMatchObject({
      workspaceId,
      projectId,
      libraryId: null,
      kind: "image",
      name: "logo.png",
      mime: "image/png",
      size: bytes.length,
      sha256: sha256(bytes),
      storageKey,
      width: 640,
      height: 480,
      createdBy: editor.id,
      uploadId: ticket.uploadId,
    });
    expect(await storage.head(storageKey)).toMatchObject({
      size: bytes.length,
      sha256: sha256(bytes),
    });
    expect(await storage.head(assetUploadKey(workspaceId, ticket.uploadId))).toBeUndefined();

    const job = await variants.getJob(assetJobId(QUEUE_NAMES.assetVariants, asset.id));
    expect(job?.data).toEqual({ assetId: asset.id });
    const outbox = await db
      .select()
      .from(assetJobOutbox)
      .where(eq(assetJobOutbox.assetId, asset.id));
    expect(outbox).toEqual([expect.objectContaining({ queue: QUEUE_NAMES.assetVariants })]);
    expect(outbox[0]?.dispatchedAt).toBeInstanceOf(Date);

    const listed = await call(viewer.cookie, "GET", `/assets?projectId=${projectId}`);
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as Asset[]).map((a) => [a.id, a.status])).toEqual([
      [asset.id, "ready"],
    ]);
  });

  it("reuses bytes the caller can read without a PUT, one row per upload request", async () => {
    const { owner, editor, projectId, otherProjectId } = await setup();
    const bytes = pngBytes();
    const first = await upload(editor.cookie, bytes, { projectId });

    const ticket = await requestUpload(
      owner.cookie,
      file(bytes, { projectId: otherProjectId, name: "copy.png" }),
    );
    expect(ticket).toEqual({ uploadId: ticket.uploadId, status: "exists" });
    const res = await confirm(owner.cookie, ticket.uploadId);
    expect(res.status).toBe(201);
    const second = (await res.json()) as Asset;
    expect(second.id).not.toBe(first.asset.id);

    // Retrying the confirmation, also concurrently, returns the same asset.
    const retries = await Promise.all([
      confirm(owner.cookie, ticket.uploadId),
      confirm(owner.cookie, ticket.uploadId),
    ]);
    for (const retry of retries) expect(((await retry.json()) as Asset).id).toBe(second.id);

    const rows = await rowsOf(bytes);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.storageKey)).size).toBe(1);
    const listed = await call(owner.cookie, "GET", `/assets?projectId=${otherProjectId}`);
    expect(((await listed.json()) as Asset[]).map((a) => a.name)).toEqual(["copy.png"]);
  });

  it("returns the original asset when a confirmed upload is confirmed again concurrently", async () => {
    const { editor, projectId } = await setup();
    const bytes = pngBytes();
    const ticket = await requestUpload(editor.cookie, file(bytes, { projectId }));
    expect((await putTo(ticket, bytes)).status).toBe(200);
    const results = await Promise.all([
      confirm(editor.cookie, ticket.uploadId),
      confirm(editor.cookie, ticket.uploadId),
      confirm(editor.cookie, ticket.uploadId),
    ]);
    const ids = await Promise.all(results.map(async (res) => ((await res.json()) as Asset).id));
    expect(new Set(ids).size).toBe(1);
    expect(await rowsOf(bytes)).toHaveLength(1);
  });

  it("asks for an upload again when the stored object of an existing row is gone", async () => {
    const { editor, workspaceId, projectId } = await setup();
    const bytes = pngBytes();
    await upload(editor.cookie, bytes, { projectId });
    const storageKey = assetStorageKey(workspaceId, sha256(bytes));
    await storage.delete(storageKey);

    const { ticket } = await upload(editor.cookie, bytes, { projectId, name: "again.png" });
    expect(ticket.status).toBe("upload");
    expect((await storage.head(storageKey))?.sha256).toBe(sha256(bytes));
  });

  it("tells clients the size limit of each kind", async () => {
    const { editor } = await setup();
    expect((await call(undefined, "GET", "/assets/limits")).status).toBe(401);
    const res = await call(editor.cookie, "GET", "/assets/limits");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      maxBytes: {
        image: 4096,
        font: 10 * 1024 * 1024,
        icon: 1024 * 1024,
        video: 100 * 1024 * 1024,
        file: 20 * 1024 * 1024,
        script: 5 * 1024 * 1024,
        style: 5 * 1024 * 1024,
      },
    });
  });

  it("reports the status of the caller's own uploads, rejected ones included", async () => {
    const { editor, viewer, projectId } = await setup();
    const { asset: png } = await upload(editor.cookie, pngBytes(), { projectId });
    const { asset: svg } = await upload(editor.cookie, svgBytes(), {
      projectId,
      name: "logo.svg",
      mime: "image/svg+xml",
    });
    const statuses = (cookie: string, ids: unknown) =>
      call(cookie, "POST", "/assets/statuses", { ids });
    const read = async (cookie: string, ids: string[]) =>
      ((await (await statuses(cookie, ids)).json()) as { id: string; status: string }[]).sort(
        (a, b) => a.id.localeCompare(b.id),
      );

    expect(await read(editor.cookie, [png.id, svg.id.toUpperCase(), randomUUID()])).toEqual(
      [
        { id: png.id, status: "ready" },
        { id: svg.id, status: "pending" },
      ].sort((a, b) => a.id.localeCompare(b.id)),
    );
    await db.update(assets).set({ status: "rejected" }).where(eq(assets.id, svg.id));
    expect(await read(editor.cookie, [svg.id])).toEqual([{ id: svg.id, status: "rejected" }]);
    // The list leaves it out; someone else's upload is not reported, even to a project member.
    const listed = (await (
      await call(viewer.cookie, "GET", `/assets?projectId=${projectId}`)
    ).json()) as Asset[];
    expect(listed.map((a) => a.id)).toEqual([png.id]);
    expect(await read(viewer.cookie, [png.id, svg.id])).toEqual([]);

    expect(await errorCode(await statuses(editor.cookie, []))).toBe("validation");
    expect(await errorCode(await statuses(editor.cookie, ["not-a-uuid"]))).toBe("validation");
    expect((await call(undefined, "POST", "/assets/statuses", { ids: [png.id] })).status).toBe(401);
  });

  it("rejects disallowed types and oversized files with validation", async () => {
    const { editor, projectId } = await setup();
    const bytes = pngBytes();
    for (const [extra, path] of [
      [{ mime: "text/html" }, "mime"],
      [{ mime: "image/svg+xml", kind: "font" }, "mime"],
      [{ kind: "script", mime: "application/x-sh" }, "mime"],
      [{ size: 4097 }, "size"],
      [{ sha256: "z".repeat(64) }, "sha256"],
    ] as const) {
      const res = await call(editor.cookie, "POST", "/assets/upload-requests", {
        ...file(bytes, { projectId }),
        ...extra,
      });
      expect(res.status).toBe(400);
      expect(await validationPath(res)).toEqual(["validation", path]);
    }
    const noOwner = await call(editor.cookie, "POST", "/assets/upload-requests", file(bytes, {}));
    expect(await errorCode(noOwner)).toBe("validation");
    expect(await errorCode(await confirm(editor.cookie, "not-a-uuid"))).toBe("validation");
  });

  it("forbids users without editProject and outsiders", async () => {
    const { owner, editor, viewer, workspaceId, projectId } = await setup();
    const outsider = await signIn();
    const body = file(pngBytes(), { projectId });
    for (const cookie of [viewer.cookie, outsider.cookie]) {
      const res = await call(cookie, "POST", "/assets/upload-requests", body);
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe("forbidden");
    }
    const listed = await call(outsider.cookie, "GET", `/assets?projectId=${projectId}`);
    expect(await errorCode(listed)).toBe("forbidden");
    const missing = await call(viewer.cookie, "GET", `/assets?projectId=${randomUUID()}`);
    expect(await errorCode(missing)).toBe("forbidden");

    // Uploads are confirmed by their requester only, who must still have edit rights.
    const bytes = pngBytes();
    const ticket = await requestUpload(editor.cookie, file(bytes, { projectId }));
    expect((await putTo(ticket, bytes)).status).toBe(200);
    expect(await errorCode(await confirm(owner.cookie, ticket.uploadId))).toBe("not_found");
    const demoted = await call(
      owner.cookie,
      "PATCH",
      `/workspaces/${workspaceId}/members/${editor.id}`,
      {
        role: "viewer",
      },
    );
    expect(demoted.status).toBe(200);
    expect(await errorCode(await confirm(editor.cookie, ticket.uploadId))).toBe("forbidden");
  });

  it("refuses to confirm a file that was never uploaded", async () => {
    const { editor, projectId } = await setup();
    const ticket = await requestUpload(editor.cookie, file(pngBytes(), { projectId }));
    const res = await confirm(editor.cookie, ticket.uploadId);
    expect(res.status).toBe(404);
    expect(await errorCode(res)).toBe("not_found");
    expect(await errorCode(await confirm(editor.cookie, randomUUID()))).toBe("not_found");
  });

  it("never stores bytes under a hash they do not have", async () => {
    const { editor, workspaceId, projectId } = await setup();
    const bytes = pngBytes();
    const forged = Buffer.from(bytes);
    forged[forged.length - 1] = (forged.at(-1) ?? 0) ^ 1;
    const storageKey = assetStorageKey(workspaceId, sha256(bytes));

    // The presigned PUT carries the checksum: the store refuses other bytes.
    const ticket = await requestUpload(editor.cookie, file(bytes, { projectId }));
    const stagingKey = assetUploadKey(workspaceId, ticket.uploadId);
    expect((await putTo(ticket, forged)).status).toBe(400);
    expect(await storage.head(stagingKey)).toBeUndefined();

    // Written around the presigned URL (no store checksum): the confirmation re-hashes, refuses
    // and deletes the staging object only.
    const putRaw = (body: Buffer) =>
      storage.client.send(
        new PutObjectCommand({ Bucket: storage.bucket, Key: stagingKey, Body: body }),
      );
    await putRaw(forged);
    const wrongHash = await confirm(editor.cookie, ticket.uploadId);
    expect(await validationPath(wrongHash)).toEqual(["validation", "sha256"]);
    expect(await storage.head(stagingKey)).toBeUndefined();
    expect(await storage.head(storageKey)).toBeUndefined();

    await putRaw(Buffer.concat([bytes, Buffer.from("!")]));
    const wrongSize = await confirm(editor.cookie, ticket.uploadId);
    expect(await validationPath(wrongSize)).toEqual(["validation", "size"]);
    expect(await rowsOf(bytes)).toEqual([]);

    // The right bytes, without a store checksum, are accepted after re-hashing.
    await putRaw(bytes);
    expect((await confirm(editor.cookie, ticket.uploadId)).status).toBe(201);
    expect((await storage.head(storageKey))?.sha256).toBe(sha256(bytes));
  });

  it("keeps another upload's bytes when a concurrent confirmation of the same hash fails", async () => {
    const { editor, workspaceId, projectId } = await setup();
    const bytes = pngBytes();
    const good = await requestUpload(editor.cookie, file(bytes, { projectId, name: "good.png" }));
    const bad = await requestUpload(editor.cookie, file(bytes, { projectId, name: "bad.png" }));
    expect((await putTo(good, bytes)).status).toBe(200);
    await storage.client.send(
      new PutObjectCommand({
        Bucket: storage.bucket,
        Key: assetUploadKey(workspaceId, bad.uploadId),
        Body: Buffer.concat([bytes, Buffer.from("tampered")]),
      }),
    );

    const [ok, failed] = await Promise.all([
      confirm(editor.cookie, good.uploadId),
      confirm(editor.cookie, bad.uploadId),
    ]);
    expect(ok.status).toBe(201);
    expect(await validationPath(failed)).toEqual(["validation", "size"]);
    const storageKey = assetStorageKey(workspaceId, sha256(bytes));
    expect(await storage.computeSha256(storageKey)).toBe(sha256(bytes));
    expect((await rowsOf(bytes)).map((row) => row.name)).toEqual(["good.png"]);
  });

  it("stores the type detected from the bytes, not the declared one", async () => {
    const { owner, editor, projectId, otherProjectId } = await setup();
    // SVG declared as PNG: stored as SVG and sanitized, never turned into raster variants.
    const svg = svgBytes();
    const { asset } = await upload(
      editor.cookie,
      svg,
      { projectId, name: "logo.png" },
      { width: 24 },
    );
    expect(asset.mime).toBe("image/svg+xml");
    expect(asset.status).toBe("pending");
    expect(asset.width).toBe(24);
    expect(
      (await sanitize.getJob(assetJobId(QUEUE_NAMES.assetSanitizeSvg, asset.id)))?.data,
    ).toEqual({ assetId: asset.id });
    expect(await variants.getJob(assetJobId(QUEUE_NAMES.assetVariants, asset.id))).toBeUndefined();

    // Reusing the stored SVG under another declared type keeps the detected type.
    const { ticket, asset: reused } = await upload(owner.cookie, svg, {
      projectId: otherProjectId,
      mime: "image/webp",
    });
    expect(ticket.status).toBe("exists");
    expect(reused.mime).toBe("image/svg+xml");
    expect(
      (await sanitize.getJob(assetJobId(QUEUE_NAMES.assetSanitizeSvg, reused.id)))?.data,
    ).toEqual({ assetId: reused.id });

    expect(reused.status).toBe("pending");

    // A rejected SVG is no longer listed, nor reused as a source.
    await db.update(assets).set({ status: "rejected" }).where(eq(assets.id, asset.id));
    const listed = await call(editor.cookie, "GET", `/assets?projectId=${projectId}`);
    expect(((await listed.json()) as Asset[]).map((a) => a.id)).not.toContain(asset.id);
    await db.update(assets).set({ status: "rejected" }).where(eq(assets.id, reused.id));
    const again = await requestUpload(editor.cookie, file(svg, { projectId, name: "again.svg" }));
    expect(again.status).toBe("upload");

    // Content that is not allowed for the kind is refused, whatever was declared.
    const font = svgBytes();
    const fontTicket = await requestUpload(
      editor.cookie,
      file(font, { projectId, kind: "font", mime: "font/woff2", name: "x.woff2" }),
    );
    expect((await putTo(fontTicket, font)).status).toBe(200);
    expect(await validationPath(await confirm(editor.cookie, fontTicket.uploadId))).toEqual([
      "validation",
      "mime",
    ]);

    // Icons are SVG only; dimensions are kept for images only.
    const { asset: icon } = await upload(
      editor.cookie,
      svgBytes(),
      { projectId, kind: "icon", mime: "image/svg+xml", name: "arrow.svg" },
      { width: 24, height: 24 },
    );
    expect(icon.width).toBeNull();
  });

  it("requires an upload from a guest who cannot read the project holding the bytes", async () => {
    const { owner, projectId, otherProjectId } = await setup();
    const secret = pngBytes();
    await upload(owner.cookie, secret, { projectId: otherProjectId, name: "secret.png" });

    const guest = await signIn();
    const invited = await call(owner.cookie, "POST", `/projects/${projectId}/guests`, {
      email: guest.email,
      permission: "edit",
    });
    expect(invited.status).toBe(201);

    const ticket = await requestUpload(guest.cookie, file(secret, { projectId }));
    expect(ticket.status).toBe("upload");
    expect(await errorCode(await confirm(guest.cookie, ticket.uploadId))).toBe("not_found");
    // Proving possession by uploading the bytes is enough.
    expect((await putTo(ticket, secret)).status).toBe(200);
    expect((await confirm(guest.cookie, ticket.uploadId)).status).toBe(201);
  });

  it("sends jobs left in the outbox on the next sweep", async () => {
    const { editor, projectId } = await setup();
    const { asset } = await upload(editor.cookie, pngBytes(), { projectId });
    const jobId = assetJobId(QUEUE_NAMES.assetVariants, asset.id);
    await (await variants.getJob(jobId))?.remove();
    // As if the process died between the commit and the dispatch.
    await db
      .update(assetJobOutbox)
      .set({ dispatchedAt: null, createdAt: sql`now() - interval '1 hour'` })
      .where(eq(assetJobOutbox.assetId, asset.id));

    expect(await app.get(AssetJobsService).sweep()).toBeGreaterThanOrEqual(1);
    expect((await variants.getJob(jobId))?.data).toEqual({ assetId: asset.id });
    const [entry] = await db
      .select()
      .from(assetJobOutbox)
      .where(eq(assetJobOutbox.assetId, asset.id));
    expect(entry?.dispatchedAt).toBeInstanceOf(Date);
  });

  it("runs a re-armed outbox entry again even when its previous job failed", async () => {
    const { editor, projectId } = await setup();
    const { asset } = await upload(editor.cookie, svgBytes(), { projectId });
    const jobId = assetJobId(QUEUE_NAMES.assetSanitizeSvg, asset.id);
    await (await sanitize.getJob(jobId))?.remove();
    await sanitize.add(QUEUE_NAMES.assetSanitizeSvg, { assetId: asset.id }, { jobId, attempts: 1 });
    const worker = new Worker(
      QUEUE_NAMES.assetSanitizeSvg,
      () => Promise.reject(new Error("storage down")),
      { connection: new Redis(redisUrl, { maxRetriesPerRequest: null }) },
    );
    try {
      for (let i = 0; (await sanitize.getJobState(jobId)) !== "failed"; i++) {
        if (i > 200) throw new Error("job did not fail");
        await delay(25);
      }
    } finally {
      await worker.close();
    }
    // The asset changed meanwhile (e.g. its mime): the trigger re-armed the entry.
    await db
      .update(assetJobOutbox)
      .set({ dispatchedAt: null, createdAt: sql`now() - interval '1 hour'` })
      .where(eq(assetJobOutbox.assetId, asset.id));

    await app.get(AssetJobsService).sweep();
    expect(await sanitize.getJobState(jobId)).toBe("waiting");
  });

  it("uploads to workspace and project libraries with library permissions", async () => {
    const { editor, viewer, workspaceId, projectId } = await setup();
    const outsider = await signIn();
    const workspaceLibrary = await insertLibrary(workspaceId, null);
    const projectLibrary = await insertLibrary(workspaceId, projectId);

    for (const libraryId of [workspaceLibrary, projectLibrary]) {
      const { asset } = await upload(editor.cookie, pngBytes(), { libraryId });
      const [row] = await db.select().from(assets).where(eq(assets.id, asset.id));
      expect(row).toMatchObject({ workspaceId, libraryId, projectId: null });

      const denied = await call(
        viewer.cookie,
        "POST",
        "/assets/upload-requests",
        file(pngBytes(), { libraryId }),
      );
      expect(await errorCode(denied)).toBe("forbidden");
      const listed = await call(viewer.cookie, "GET", `/assets?libraryId=${libraryId}`);
      expect(((await listed.json()) as Asset[]).map((a) => a.id)).toEqual([asset.id]);
      const hidden = await call(outsider.cookie, "GET", `/assets?libraryId=${libraryId}`);
      expect(await errorCode(hidden)).toBe("forbidden");
    }
    const unknown = await call(
      editor.cookie,
      "POST",
      "/assets/upload-requests",
      file(pngBytes(), { libraryId: randomUUID() }),
    );
    expect(await errorCode(unknown)).toBe("forbidden");
  });

  it("reads past a long prolog to find an SVG root and keeps JSON that looks like a font", async () => {
    const { editor, projectId } = await setup();
    const license = `<!-- ${"Licensed under the Apache License, Version 2.0. ".repeat(200)} -->\n`;
    const svg = Buffer.from(
      `${license}<svg xmlns="http://www.w3.org/2000/svg" id="${randomUUID()}"/>`,
    );
    expect(svg.length).toBeGreaterThan(4096);
    const { asset } = await upload(editor.cookie, svg, {
      projectId,
      kind: "icon",
      mime: "image/svg+xml",
      name: "licensed.svg",
    });
    expect(asset.mime).toBe("image/svg+xml");

    // The same kind of file declared as a stylesheet is SVG, not CSS: refused for the kind.
    const disguised = Buffer.from(`${license}<svg id="${randomUUID()}"/>`);
    const ticket = await requestUpload(
      editor.cookie,
      file(disguised, { projectId, kind: "style", mime: "text/css", name: "x.css" }),
    );
    expect((await putTo(ticket, disguised)).status).toBe(200);
    expect(await validationPath(await confirm(editor.cookie, ticket.uploadId))).toEqual([
      "validation",
      "mime",
    ]);

    const json = Buffer.from("true");
    const { asset: data } = await upload(editor.cookie, json, {
      projectId,
      kind: "file",
      mime: "application/json",
      name: "flag.json",
    });
    expect(data.mime).toBe("application/json");
  });

  it("refuses to replay a confirmation to a requester who lost edit rights", async () => {
    const { owner, editor, workspaceId, projectId } = await setup();
    const { ticket } = await upload(editor.cookie, pngBytes(), { projectId });
    expect((await confirm(editor.cookie, ticket.uploadId)).status).toBe(201);
    const demoted = await call(
      owner.cookie,
      "PATCH",
      `/workspaces/${workspaceId}/members/${editor.id}`,
      { role: "viewer" },
    );
    expect(demoted.status).toBe(200);
    expect(await errorCode(await confirm(editor.cookie, ticket.uploadId))).toBe("forbidden");
  });

  it("keeps sweeping when one outbox entry cannot be dispatched", async () => {
    const { editor, projectId } = await setup();
    const { asset } = await upload(editor.cookie, pngBytes(), { projectId });
    const jobId = assetJobId(QUEUE_NAMES.assetVariants, asset.id);
    await (await variants.getJob(jobId))?.remove();
    await db
      .update(assetJobOutbox)
      .set({ dispatchedAt: null, createdAt: sql`now() - interval '1 hour'` })
      .where(eq(assetJobOutbox.assetId, asset.id));
    // An older entry that always fails to dispatch.
    await db.insert(assetJobOutbox).values({
      assetId: asset.id,
      queue: "no-such-queue",
      createdAt: sql`now() - interval '2 hours'`,
    });

    await app.get(AssetJobsService).sweep();
    expect((await variants.getJob(jobId))?.data).toEqual({ assetId: asset.id });
    const entries = await db
      .select()
      .from(assetJobOutbox)
      .where(eq(assetJobOutbox.assetId, asset.id));
    const pending = entries.filter((entry) => entry.dispatchedAt === null).map((e) => e.queue);
    expect(pending).toEqual(["no-such-queue"]);
    await db.delete(assetJobOutbox).where(eq(assetJobOutbox.queue, "no-such-queue"));
  });
});
