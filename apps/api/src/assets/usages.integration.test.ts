import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import {
  addBoard,
  addNode,
  addPage,
  AssetId,
  componentSourceDoc,
  createComponent,
  newId,
  pageSourceDoc,
  projectDoc,
  type DocId,
  type PageId,
} from "@virta/schema";
import {
  applyStoredDoc,
  createDb,
  docs,
  docUpdates,
  libraries,
  loadDocState,
  type Db,
} from "@virta/schema/db";
import { PROJECT_EVENTS_CHANNEL, parseProjectEventEnvelope } from "@virta/schema/project-events";
import {
  assetStorageKey,
  assetUploadKey,
  ObjectStorage,
  storageEnvShape,
} from "@virta/schema/storage";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { AppModule } from "../app.module";
import { DocFlushService } from "../collab/doc-flush.service";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import { UsagesService, type AssetUsagesDto } from "./usages.service";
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
  url.pathname = "/15";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

const sha256 = (body: Uint8Array | string) => createHash("sha256").update(body).digest("hex");
const pngBytes = () => Buffer.from(`\x89PNG\r\n\x1a\n${randomUUID()}`, "latin1");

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

describe("asset usages", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  const subscriber = new Redis(redisUrl);
  /** Aliases named by the project events received, per project. */
  const events = new Map<string, string[][]>();
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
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

  const signIn = async () => {
    const address = `user-${randomUUID()}@example.com`;
    const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.15`;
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
    const me = (await (await call(cookie, "GET", "/auth/me")).json()) as { id: string };
    return { cookie, email: address, id: me.id };
  };

  /** A workspace of its own with a project, a viewer of the workspace and an outsider. */
  const setup = async () => {
    const owner = await signIn();
    const viewer = await signIn();
    const outsider = await signIn();
    const workspace = (await (
      await call(owner.cookie, "POST", "/workspaces", { name: "Studio" })
    ).json()) as { id: string };
    const member = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/members`, {
      email: viewer.email,
      role: "viewer",
    });
    expect(member.status).toBe(201);
    const created = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
      name: "Landing",
    });
    expect(created.status).toBe(201);
    const project = (await created.json()) as { id: string; rootDocId: string };
    return { owner, viewer, outsider, workspaceId: workspace.id, project };
  };

  const upload = async (
    cookie: string,
    workspaceId: string,
    owner: string | { libraryId: string },
  ) => {
    const bytes = pngBytes();
    const res = await call(cookie, "POST", "/assets/upload-requests", {
      ...(typeof owner === "string" ? { projectId: owner } : owner),
      name: "hero.png",
      mime: "image/png",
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

  /** Applies `edit` to the persisted state of `docId` and stores the update, as collab would. */
  const editStored = async (docId: string, actorId: string, edit: (doc: Y.Doc) => void) => {
    const stored = await loadDocState(db, docId);
    if (!stored) throw new Error(`Doc ${docId} not found`);
    const doc = new Y.Doc();
    applyStoredDoc(doc, stored);
    const updates: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => updates.push(update));
    edit(doc);
    for (const update of updates) {
      await db
        .insert(docUpdates)
        .values({ docId, update: Buffer.from(update), actorId, actorKind: "user" });
    }
  };

  const createSource = async (
    cookie: string,
    projectId: string,
    kind: "pages" | "components",
    body?: unknown,
  ) => {
    const res = await call(cookie, "POST", `/projects/${projectId}/${kind}`, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { sourceDocId: string }).sourceDocId;
  };

  const page = (id: PageId, name: string, sourceDocId: string, attachments: string[] = []) => ({
    id,
    name,
    sourceDocId: sourceDocId as DocId,
    meta: { tags: [] },
    attachments: attachments.map((id) => AssetId.parse(id)),
    datasets: {},
    kind: "screen" as const,
    deterministic: true,
  });

  const nodeBase = { x: 0, y: 0, w: 100, h: 100, rotation: 0, locked: false };

  const usagesOf = async (cookie: string, projectId: string) => {
    const res = await call(cookie, "GET", `/projects/${projectId}/asset-usages`);
    expect(res.status).toBe(200);
    return ((await res.json()) as AssetUsagesDto).usages;
  };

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
      events.set(envelope.projectId, [
        ...(events.get(envelope.projectId) ?? []),
        envelope.event.aliases,
      ]);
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
      // Every request checks for changes; coalescing is what the tests count.
      ASSET_USAGES_FRESH_MS: "0",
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    subscriber.disconnect();
    await app.close();
    for (const key of keys) await storage.delete(key);
    storage.close();
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  it("reports an asset used by id in one page and through an alias in another", async () => {
    const { owner, viewer, outsider, workspaceId, project } = await setup();
    const hero = await upload(owner.cookie, workspaceId, project.id);
    const icon = await upload(owner.cookie, workspaceId, project.id);
    expect(
      (
        await call(owner.cookie, "POST", `/projects/${project.id}/asset-aliases`, {
          alias: "hero",
          assetId: hero,
        })
      ).status,
    ).toBe(201);
    const homeSource = await createSource(owner.cookie, project.id, "pages");
    const aboutSource = await createSource(owner.cookie, project.id, "pages");
    const cardId = newId<"ComponentId">();
    const cardSource = await createSource(owner.cookie, project.id, "components", {
      componentId: cardId,
    });
    const home = newId<"PageId">();
    const about = newId<"PageId">();
    const boardId = newId<"BoardId">();
    const frameId = newId<"NodeId">();
    const imageId = newId<"NodeId">();
    await editStored(project.rootDocId, owner.id, (doc) => {
      const accessor = projectDoc(doc);
      addPage(accessor, page(home, "Home", homeSource), "user");
      addPage(accessor, page(about, "About", aboutSource, [icon]), "user");
      addBoard(
        accessor,
        { id: boardId, name: "Flow", order: 0, nodes: {}, flows: {}, startingPoints: {} },
        "user",
      );
      addNode(
        accessor,
        boardId,
        {
          ...nodeBase,
          id: frameId,
          type: "frame",
          pageId: about,
          snapshotId: null,
          viewport: { width: 1280, height: "auto" },
          clip: true,
        },
        "user",
      );
      addNode(
        accessor,
        boardId,
        { ...nodeBase, id: imageId, type: "image", assetId: AssetId.parse(icon) },
        "user",
      );
      const prefix = String(accessor.library.get("prefix"));
      const card = createComponent(
        accessor,
        { id: cardId, tag: `${prefix}-card`, name: "Card" },
        {},
        "user",
      );
      if (!card.ok) throw new Error(card.error);
    });
    await editStored(homeSource, owner.id, (doc) =>
      pageSourceDoc(doc).replace("html", `<main><img src="asset://${hero}"></main>`, "user"),
    );
    await editStored(aboutSource, owner.id, (doc) =>
      pageSourceDoc(doc).replace("css", `.hero { background: url(asset://@hero); }`, "user"),
    );
    await editStored(cardSource, owner.id, (doc) =>
      componentSourceDoc(doc).replace(
        "css",
        `:host { background: url("asset://${icon}"); }`,
        "user",
      ),
    );

    const usages = await usagesOf(viewer.cookie, project.id);
    expect(usages[hero]).toEqual(
      expect.arrayContaining([
        { kind: "page", pageId: home, name: "Home", frame: null, via: ["id"] },
        {
          kind: "page",
          pageId: about,
          name: "About",
          frame: { boardId, nodeId: frameId },
          via: ["@hero"],
        },
      ]),
    );
    expect(usages[hero]).toHaveLength(2);
    expect(usages[icon]).toEqual(
      expect.arrayContaining([
        {
          kind: "page",
          pageId: about,
          name: "About",
          frame: { boardId, nodeId: frameId },
          via: ["attachment"],
        },
        { kind: "image", boardId, boardName: "Flow", nodeId: imageId, via: ["id"] },
        { kind: "component", componentId: cardId, name: "Card", via: ["id"] },
      ]),
    );
    expect(usages[icon]).toHaveLength(3);

    // Repointing the alias moves its usage without any document update.
    expect(
      (
        await call(owner.cookie, "PATCH", `/projects/${project.id}/asset-aliases/hero`, {
          assetId: icon,
        })
      ).status,
    ).toBe(200);
    const repointed = await usagesOf(viewer.cookie, project.id);
    expect(repointed[hero]).toEqual([
      { kind: "page", pageId: home, name: "Home", frame: null, via: ["id"] },
    ]);
    // The about page now uses the icon both ways: one usage, two ways.
    expect(repointed[icon]).toHaveLength(3);
    expect(repointed[icon]).toContainEqual({
      kind: "page",
      pageId: about,
      name: "About",
      frame: { boardId, nodeId: frameId },
      via: ["@hero", "attachment"],
    });

    // A document update is picked up: the home page no longer uses the hero.
    await editStored(homeSource, owner.id, (doc) =>
      pageSourceDoc(doc).replace("html", "<main></main>", "user"),
    );
    expect((await usagesOf(viewer.cookie, project.id))[hero]).toBeUndefined();

    // So is an update of a component source.
    await editStored(cardSource, owner.id, (doc) =>
      componentSourceDoc(doc).replace("template", `<img src="asset://${hero}">`, "user"),
    );
    expect((await usagesOf(viewer.cookie, project.id))[hero]).toEqual([
      { kind: "component", componentId: cardId, name: "Card", via: ["id"] },
    ]);

    // Only callers who can view the project get its usages.
    const denied = await call(outsider.cookie, "GET", `/projects/${project.id}/asset-usages`);
    expect([403, 404]).toContain(denied.status);
    expect((await call(undefined, "GET", `/projects/${project.id}/asset-usages`)).status).toBe(401);
  });

  it("deletes an asset with its aliases, for editors only", async () => {
    const { owner, viewer, outsider, workspaceId, project } = await setup();
    const hero = await upload(owner.cookie, workspaceId, project.id);
    expect(
      (
        await call(owner.cookie, "POST", `/projects/${project.id}/asset-aliases`, {
          alias: "hero",
          assetId: hero,
        })
      ).status,
    ).toBe(201);
    expect((await call(viewer.cookie, "DELETE", `/assets/${hero}`)).status).toBe(403);
    expect((await call(outsider.cookie, "DELETE", `/assets/${hero}`)).status).toBe(404);
    expect((await call(owner.cookie, "DELETE", `/assets/${randomUUID()}`)).status).toBe(404);
    // Creating the alias announced it already: wait for that event before counting.
    await expect.poll(() => events.get(project.id)?.length).toBe(1);
    expect((await call(owner.cookie, "DELETE", `/assets/${hero}`)).status).toBe(204);
    // Open editors are told to resolve the deleted asset's aliases again.
    await expect.poll(() => events.get(project.id)).toEqual([["hero"], ["hero"]]);
    const listed = await call(owner.cookie, "GET", `/assets?projectId=${project.id}`);
    expect(await listed.json()).toEqual([]);
    const aliases = await call(owner.cookie, "GET", `/projects/${project.id}/asset-aliases`);
    expect(await aliases.json()).toEqual([]);
  });

  it("refuses to delete a library asset, shared with other projects", async () => {
    const { owner, workspaceId } = await setup();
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
    const shared = await upload(owner.cookie, workspaceId, { libraryId });
    const res = await call(owner.cookie, "DELETE", `/assets/${shared}`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: { code: "conflict", details: { reason: "asset_shared" } },
    });
  });

  it("shares one check and one scan among concurrent requests", async () => {
    const { owner, viewer, workspaceId, project } = await setup();
    const hero = await upload(owner.cookie, workspaceId, project.id);
    const source = await createSource(owner.cookie, project.id, "pages");
    await editStored(project.rootDocId, owner.id, (doc) => {
      addPage(projectDoc(doc), page(newId<"PageId">(), "Home", source), "user");
    });
    await editStored(source, owner.id, (doc) =>
      pageSourceDoc(doc).replace("html", `<img src="asset://${hero}">`, "user"),
    );
    const rescan = vi.spyOn(
      UsagesService.prototype as unknown as { rescan: () => Promise<unknown> },
      "rescan",
    );
    const all = () =>
      Promise.all(Array.from({ length: 10 }, () => usagesOf(viewer.cookie, project.id)));

    const first = await all();
    expect(rescan).toHaveBeenCalledTimes(1);
    for (const usages of first) expect(usages[hero]).toHaveLength(1);
    // Nothing changed: the version check alone serves them.
    await all();
    expect(rescan).toHaveBeenCalledTimes(1);
    // A document update makes the next requests scan once more.
    await editStored(source, owner.id, (doc) =>
      pageSourceDoc(doc).replace("html", "<main></main>", "user"),
    );
    for (const usages of await all()) expect(usages[hero]).toBeUndefined();
    expect(rescan).toHaveBeenCalledTimes(2);
  });

  it("answers 503 when a live document cannot be flushed", async () => {
    const { viewer, project } = await setup();
    vi.spyOn(DocFlushService.prototype, "flush").mockRejectedValue(new Error("collab down"));
    const res = await call(viewer.cookie, "GET", `/projects/${project.id}/asset-usages`);
    expect(res.status).toBe(503);
    vi.restoreAllMocks();
    expect((await call(viewer.cookie, "GET", `/projects/${project.id}/asset-usages`)).status).toBe(
      200,
    );
  });
});
