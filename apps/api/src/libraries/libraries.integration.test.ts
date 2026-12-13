import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Test } from "@nestjs/testing";
import { createBearerAuthenticate } from "@virta/mcp/auth";
import { registerLibraryReads } from "@virta/mcp/library-reads";
import { registerLibraryWrites } from "@virta/mcp/library-writes";
import { createServer, MCP_PATH } from "@virta/mcp/server";
import { startLibraryTools } from "@virta/mcp/testing/read-harness";
import { ToolRegistry, type McpActor } from "@virta/mcp/tools";
import {
  DocId,
  addPage,
  componentSourceDocId,
  createComponent,
  newId,
  projectDoc,
  readComponents,
  updateComponentMeta,
  writeComponent,
} from "@virta/schema";
import { createCredentialVerifier, generateApiToken } from "@virta/schema/api-tokens";
import {
  apiTokens,
  applyStoredDoc,
  assets,
  assetAliases,
  projectAssetReferences,
  auditLog,
  createDb,
  docCheckpoints,
  docs,
  docUpdates,
  libraries,
  libraryVersions,
  libraryVersionSources,
  loadDocState,
  projectGuests,
  workspaceMembers,
  projectLibraryComponentPins,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import { findMcpCredential } from "@virta/schema/oauth";
import { hasTailwindImport } from "@virta/schema/ops";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
import { LibrariesService } from "./libraries.service";
import { seedShadcn } from "./shadcn";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { IncomingMessage } from "node:http";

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
  url.pathname = "/13";
  return url.toString();
})();
const mailApi = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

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

describe("libraries", () => {
  const admin = postgres(adminUrl, { max: 1 });
  const redis = new Redis(redisUrl);
  let db: Db;
  let app: NestExpressApplication;
  let base: string;

  const email = () => `user-${randomUUID()}@example.com`;
  const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.3`;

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
    const address = email();
    const res = await fetch(`${base}/auth/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip() },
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

  const errorCode = async (res: Response) =>
    ((await res.json()) as { error: { code: string } }).error.code;

  /** Owner creates a workspace with an editor and a viewer, and a project in it. */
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
    const created = await call(owner.cookie, "POST", `/workspaces/${workspace.id}/projects`, {
      name: "Landing",
    });
    expect(created.status).toBe(201);
    const project = (await created.json()) as { id: string; rootDocId: string };
    return { owner, editor, viewer, project, workspaceId: workspace.id };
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
      REDIS_KEY_PREFIX: `test-${randomUUID()}:`,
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
    await db.$client.end();
    await redis.flushdb();
    redis.disconnect();
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await admin.end();
  });

  type Library = {
    id: string;
    workspaceId: string;
    docId: string;
    prefix: string;
    name: string;
    role: string;
  };

  const createLibrary = async (cookie: string, workspaceId: string, body: unknown) =>
    call(cookie, "POST", `/workspaces/${workspaceId}/libraries`, body);

  it("seeds editable recipes and Tailwind under a fresh workspace prefix", async () => {
    const { workspaceId, editor, viewer } = await setup();
    const librariesService = app.get(LibrariesService);
    await expect(seedShadcn(librariesService, workspaceId, viewer.id)).rejects.toMatchObject({
      code: "forbidden",
    });
    const library = await seedShadcn(librariesService, workspaceId, editor.id, "kit");
    expect((await seedShadcn(librariesService, workspaceId, editor.id, "kit", true)).id).toBe(
      library.id,
    );
    const state = await loadDocState(db, library.docId);
    if (!state) throw new Error("Missing draft");
    const draft = new Y.Doc();
    applyStoredDoc(draft, state);
    const project = projectDoc(draft);
    expect(hasTailwindImport(project)).toBe(true);
    const masters = readComponents(project);
    expect(masters).toHaveLength(10);
    for (const master of masters) {
      expect(master.tag).toMatch(/^kit-/);
      const source = await loadDocState(db, componentSourceDocId(library.docId, master.id));
      if (!source) throw new Error("Missing recipe");
      const doc = new Y.Doc();
      applyStoredDoc(doc, source);
      expect(doc.getText("template").toJSON()).toContain("class=");
    }
    await expect(seedShadcn(librariesService, workspaceId, editor.id, "kit")).rejects.toMatchObject(
      { code: "conflict" },
    );
  });

  it("creates a workspace library with its own document holding the prefix", async () => {
    const { editor, viewer, workspaceId } = await setup();
    const res = await createLibrary(editor.cookie, workspaceId, {
      name: "Acme UI",
      prefix: "acme",
    });
    expect(res.status).toBe(201);
    const library = (await res.json()) as Library & { latestVersion: number | null };
    expect(library).toMatchObject({
      name: "Acme UI",
      prefix: "acme",
      role: "editor",
      latestVersion: null,
    });

    const [doc] = await db.select().from(docs).where(eq(docs.id, library.docId));
    expect(doc).toMatchObject({ kind: "library", ownerId: library.id, parentDocId: null });
    const stored = await loadDocState(db, library.docId);
    if (!stored) throw new Error("Library doc not stored");
    const draft = new Y.Doc();
    applyStoredDoc(draft, stored);
    expect(projectDoc(draft).library.get("prefix")).toBe("acme");

    // Every member sees it; guests and strangers do not.
    const listed = (await (
      await call(viewer.cookie, "GET", `/workspaces/${workspaceId}/libraries`)
    ).json()) as Library[];
    expect(listed.map((l) => [l.id, l.role])).toEqual([[library.id, "viewer"]]);
    const stranger = await signIn();
    expect((await call(stranger.cookie, "GET", `/libraries/${library.id}`)).status).toBe(403);
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "library.create")));
    expect(audit).toMatchObject({ target: library.id });
  });

  it("refuses a prefix another library of the workspace uses, and a reserved one", async () => {
    const { owner, workspaceId } = await setup();
    expect(
      (await createLibrary(owner.cookie, workspaceId, { name: "A", prefix: "acme" })).status,
    ).toBe(201);
    const twin = await createLibrary(owner.cookie, workspaceId, { name: "B", prefix: "acme" });
    expect(twin.status).toBe(409);
    expect(await errorCode(twin)).toBe("conflict");
    expect(
      (await createLibrary(owner.cookie, workspaceId, { name: "C", prefix: "virta" })).status,
    ).toBe(400);
    // Prefixes are per workspace.
    const other = await setup();
    expect(
      (await createLibrary(other.owner.cookie, other.workspaceId, { name: "A", prefix: "acme" }))
        .status,
    ).toBe(201);
  });

  it("lets viewers read but never edit a library", async () => {
    const { owner, viewer, workspaceId } = await setup();
    expect(
      (await createLibrary(viewer.cookie, workspaceId, { name: "V", prefix: "view" })).status,
    ).toBe(403);
    const library = (await (
      await createLibrary(owner.cookie, workspaceId, { name: "Acme UI", prefix: "acme" })
    ).json()) as Library;
    expect((await call(viewer.cookie, "GET", `/libraries/${library.id}`)).status).toBe(200);
    const componentId = newId<"ComponentId">();
    for (const [method, path, body] of [
      ["PATCH", `/libraries/${library.id}`, { name: "Mine" }],
      ["DELETE", `/libraries/${library.id}`, undefined],
      ["POST", `/libraries/${library.id}/components`, { componentId }],
      ["POST", `/libraries/${library.id}/versions`, { changelog: "" }],
    ] as const) {
      const res = await call(viewer.cookie, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await errorCode(res)).toBe("forbidden");
    }
  });

  it("creates component sources under the library document, locked per library", async () => {
    const { editor, viewer, workspaceId } = await setup();
    const library = (await (
      await createLibrary(editor.cookie, workspaceId, { name: "Acme UI", prefix: "acme" })
    ).json()) as Library;
    const componentId = newId<"ComponentId">();
    const res = await call(editor.cookie, "POST", `/libraries/${library.id}/components`, {
      componentId,
    });
    expect(res.status).toBe(201);
    const { sourceDocId } = (await res.json()) as { sourceDocId: string };
    expect(sourceDocId).toBe(componentSourceDocId(library.docId, componentId));
    const [row] = await db.select().from(docs).where(eq(docs.id, sourceDocId));
    expect(row).toMatchObject({
      kind: "component",
      ownerId: library.id,
      parentDocId: library.docId,
    });

    const lock = await call(editor.cookie, "POST", `/libraries/${library.id}/locks/${sourceDocId}`);
    expect(lock.status).toBe(200);
    const held = await call(viewer.cookie, "POST", `/libraries/${library.id}/locks/${sourceDocId}`);
    expect(held.status).toBe(403);
    const listed = (await (
      await call(viewer.cookie, "GET", `/libraries/${library.id}/locks`)
    ).json()) as { locks: { objectId: string }[] };
    expect(listed.locks.map((l) => l.objectId)).toEqual([sourceDocId]);
  });

  it("renames, and deletes only an unlinked library with its documents", async () => {
    const { editor, project, workspaceId } = await setup();
    const library = (await (
      await createLibrary(editor.cookie, workspaceId, { name: "Acme UI", prefix: "acme" })
    ).json()) as Library;
    const renamed = await call(editor.cookie, "PATCH", `/libraries/${library.id}`, {
      name: "Acme",
    });
    expect(((await renamed.json()) as Library).name).toBe("Acme");
    const componentId = newId<"ComponentId">();
    await call(editor.cookie, "POST", `/libraries/${library.id}/components`, { componentId });

    await db.insert(projectLibraryLinks).values({ projectId: project.id, libraryId: library.id });
    const linked = await call(editor.cookie, "DELETE", `/libraries/${library.id}`);
    expect(linked.status).toBe(409);
    expect(await errorCode(linked)).toBe("conflict");
    expect((await call(editor.cookie, "GET", `/workspaces/${workspaceId}/libraries`)).ok).toBe(
      true,
    );

    await db.delete(projectLibraryLinks).where(eq(projectLibraryLinks.libraryId, library.id));
    expect((await call(editor.cookie, "DELETE", `/libraries/${library.id}`)).status).toBe(200);
    expect(await db.select().from(libraries).where(eq(libraries.id, library.id))).toEqual([]);
    expect(await db.select().from(docs).where(eq(docs.ownerId, library.id))).toEqual([]);
    // The prefix is free again.
    expect(
      (await createLibrary(editor.cookie, workspaceId, { name: "Again", prefix: "acme" })).status,
    ).toBe(201);
  });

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

  const checkpointDoc = async (checkpointId: string) => {
    const [row] = await db.select().from(docCheckpoints).where(eq(docCheckpoints.id, checkpointId));
    if (!row) throw new Error("Checkpoint not found");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, row.state);
    return doc;
  };

  /** A library of the editor with one component whose template is `<button>Go</button>`. */
  const libraryWithButton = async () => {
    const context = await setup();
    const library = (await (
      await createLibrary(context.editor.cookie, context.workspaceId, {
        name: "Acme UI",
        prefix: "acme",
      })
    ).json()) as Library;
    const componentId = newId<"ComponentId">();
    await call(context.editor.cookie, "POST", `/libraries/${library.id}/components`, {
      componentId,
    });
    await editStored(library.docId, context.editor.id, (doc) => {
      createComponent(
        projectDoc(doc),
        { id: componentId, tag: "acme-button", name: "Button", slots: [{ name: "" }] },
        {},
        "user",
      );
    });
    await editStored(componentSourceDocId(library.docId, componentId), context.editor.id, (doc) => {
      doc.getText("template").insert(0, "<button>Go</button>");
    });
    return { ...context, library, componentId };
  };

  it("copies the selected publication independently and replaces page and component instances atomically", async () => {
    const { editor, viewer, project, library, componentId } = await libraryWithButton();
    await editStored(library.docId, editor.id, (doc) => {
      const root = projectDoc(doc),
        [master] = readComponents(root);
      if (!master) throw new Error("Missing draft master");
      writeComponent(
        root,
        {
          ...master,
          props: [{ name: "label", type: "string", default: "Go" }],
          variants: [{ name: "size", values: ["sm", "lg"] }],
          slots: [{ name: "", default: "<acme-button></acme-button>" }],
        },
        "user",
      );
    });
    const js = 'this.setAttribute("role","button");';
    await editStored(componentSourceDocId(library.docId, componentId), editor.id, (doc) => {
      doc.getText("css").insert(0, "acme-button { display: block; }");
      doc.getText("js").insert(0, js);
    });
    const publish = () =>
      call(editor.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "" });
    const first = await publish();
    expect(first.status).toBe(201);
    const { id: versionId } = (await first.json()) as { id: string };
    const path = `/projects/${project.id}/libraries`;
    expect((await call(editor.cookie, "POST", path, { libraryId: library.id })).status).toBe(201);
    const copy = (cookie: string, prefix: string) =>
      call(cookie, "POST", `${path}/${library.id}/copy`, {
        name: "Local UI",
        prefix,
        versionId,
        replace: true,
      });
    expect((await copy(viewer.cookie, "acme-copy")).status).toBe(403);
    expect((await copy(editor.cookie, "acme")).status).toBe(409);
    const pageIds = [randomUUID(), randomUUID()].sort();
    for (const id of pageIds) {
      await db
        .insert(docs)
        .values({ id, kind: "page", ownerId: project.id, parentDocId: project.rootDocId });
      await editStored(project.rootDocId, editor.id, (root) =>
        addPage(
          projectDoc(root),
          {
            id: newId<"PageId">(),
            name: "Screen",
            sourceDocId: DocId.parse(id),
            meta: { tags: [] },
            attachments: [],
            datasets: {},
            kind: "screen",
            deterministic: true,
          },
          "user",
        ),
      );
      await editStored(id, editor.id, (doc) =>
        doc.getText("html").insert(0, '<acme-button data-vid="12345678">Go</acme-button>'),
      );
    }
    await editStored(componentSourceDocId(library.docId, componentId), editor.id, (doc) =>
      doc.getText("template").insert(0, "draft"),
    );
    const localId = newId<"ComponentId">();
    const localSource = componentSourceDocId(project.rootDocId, localId);
    await editStored(project.rootDocId, editor.id, (doc) => {
      const root = projectDoc(doc);
      createComponent(
        root,
        { id: localId, tag: root.library.get("prefix") + "-toolbar", name: "Toolbar" },
        {},
        "user",
      );
    });
    const nested = '<acme-button data-vid="87654321">Save</acme-button>';
    const created = await call(editor.cookie, "POST", `/projects/${project.id}/components`, {
      componentId: localId,
      source: { template: nested, css: "", js: "" },
    });
    expect(created.status).toBe(201);
    const preview = await call(
      editor.cookie,
      "GET",
      `${path}/${library.id}/versions/${versionId}/copy-preview`,
    );
    expect(await preview.json()).toEqual({ components: 1, tokens: 0, assets: 0, instances: 3 });
    const read = async (id: string) => {
      const state = await loadDocState(db, id);
      if (!state) throw new Error("Missing copied document");
      const doc = new Y.Doc();
      applyStoredDoc(doc, state);
      return doc;
    };
    for (const lockedId of [pageIds[1], localSource]) {
      const lockPath = `/projects/${project.id}/locks/${lockedId}`;
      const lock = await call(editor.cookie, "POST", lockPath);
      expect(lock.status).toBe(200);
      const { token } = (await lock.json()) as { token: string };
      expect((await copy(editor.cookie, "acme-copy")).status).toBe(423);
      expect(
        await db.select().from(libraries).where(eq(libraries.projectId, project.id)),
      ).toHaveLength(0);
      expect((await read(localSource)).getText("template").toJSON()).toBe(nested);
      expect(await (await call(editor.cookie, "GET", path)).json()).toHaveLength(1);
      expect((await call(editor.cookie, "DELETE", lockPath, { token })).status).toBe(200);
    }
    const res = await copy(editor.cookie, "acme-copy");
    expect(res.status).toBe(201);
    expect((await publish()).status).toBe(201);
    expect((await read(localSource)).getText("template").toJSON()).toBe(
      '<acme-copy-button data-vid="87654321">Save</acme-copy-button>',
    );
    const master = readComponents(projectDoc(await read(project.rootDocId))).find(
      (entry) => entry.id !== localId,
    );
    expect(master).toMatchObject({
      name: "Button",
      tag: "acme-copy-button",
      props: [{ name: "label", type: "string", default: "Go" }],
      variants: [{ name: "size", values: ["sm", "lg"] }],
      slots: [{ name: "", default: "<acme-copy-button></acme-copy-button>" }],
    });
    expect(master?.id).not.toBe(componentId);
    expect(
      (await read(componentSourceDocId(project.rootDocId, master!.id)))
        .getText("template")
        .toJSON(),
    ).toBe("<button>Go</button>");
    const source = await read(componentSourceDocId(project.rootDocId, master!.id));
    expect(source.getText("css").toJSON()).toBe("acme-copy-button { display: block; }");
    expect(source.getText("js").toJSON()).toBe(js);
    for (const id of pageIds)
      expect((await read(id)).getText("html").toJSON()).toBe(
        '<acme-copy-button data-vid="12345678">Go</acme-copy-button>',
      );
    expect(await (await call(editor.cookie, "GET", path)).json()).toEqual([]);
    const [provenance] = await db
      .select()
      .from(libraries)
      .where(eq(libraries.projectId, project.id));
    expect(provenance).toMatchObject({
      scope: "project",
      copiedFromVersionId: versionId,
      copiedFromLibraryId: library.id,
    });
    expect(
      await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.target, project.id), eq(auditLog.action, "library.copy"))),
    ).toHaveLength(1);
  });

  it("keeps the original link and shares only referenced assets with the project's guests", async () => {
    const { workspaceId, owner, editor, project, library, componentId } = await libraryWithButton();
    const [image] = await db
      .insert(assets)
      .values({
        workspaceId,
        libraryId: library.id,
        kind: "image",
        name: "logo.png",
        mime: "image/png",
        size: 9,
        sha256: "a".repeat(64),
        storageKey: "logo",
        createdBy: editor.id,
      })
      .returning();
    if (!image) throw new Error("Missing asset");
    const id = image.id;
    await db.insert(assetAliases).values({ projectId: project.id, alias: "logo", assetId: id });
    await editStored(componentSourceDocId(library.docId, componentId), editor.id, (doc) => {
      doc.getText("template").insert(0, `<img src="asset://${id}" srcset="asset://@logo 2x">`);
    });
    const first = await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, {
      changelog: "",
    });
    const { id: versionId } = (await first.json()) as { id: string };
    const base = `/projects/${project.id}/libraries`;
    expect((await call(editor.cookie, "POST", base, { libraryId: library.id })).status).toBe(201);
    const preview = await call(
      editor.cookie,
      "GET",
      `${base}/${library.id}/versions/${versionId}/copy-preview`,
    );
    expect(await preview.json()).toMatchObject({ components: 1, assets: 1, instances: 0 });
    const guest = await signIn();
    expect(
      (
        await call(owner.cookie, "POST", `/projects/${project.id}/guests`, {
          email: guest.email,
          permission: "edit",
        })
      ).status,
    ).toBe(201);
    const copy = (cookie: string) =>
      call(cookie, "POST", `${base}/${library.id}/copy`, {
        name: "Local UI",
        prefix: "local",
        versionId,
        replace: false,
      });
    expect((await copy(guest.cookie)).status).toBe(403);
    expect((await copy(editor.cookie)).status).toBe(201);
    expect(await (await call(editor.cookie, "GET", base)).json()).toHaveLength(1);
    expect((await copy(editor.cookie)).status).toBe(409);
    expect(
      (await createLibrary(editor.cookie, workspaceId, { name: "Collision", prefix: "local" }))
        .status,
    ).toBe(409);
    expect(await db.select().from(assets).where(eq(assets.workspaceId, workspaceId))).toHaveLength(
      1,
    );
    expect(
      await db
        .select()
        .from(projectAssetReferences)
        .where(eq(projectAssetReferences.projectId, project.id)),
    ).toEqual([{ projectId: project.id, assetId: id }]);
    expect((await call(editor.cookie, "DELETE", `${base}/${library.id}`)).status).toBe(204);
    const signed = await call(guest.cookie, "POST", `/projects/${project.id}/asset-urls`, {
      ids: [id],
      aliases: ["logo"],
    });
    expect(await signed.json()).toMatchObject({
      ids: { [id]: { assetId: id } },
      aliases: { logo: { assetId: id } },
    });
  });

  it("rolls back a copy exceeding the component source limit", async () => {
    const { editor, project, library, componentId } = await libraryWithButton();
    await editStored(componentSourceDocId(library.docId, componentId), editor.id, (doc) =>
      doc.getText("css").insert(0, "x".repeat(100_001)),
    );
    const published = await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, {
      changelog: "",
    });
    const { id: versionId } = (await published.json()) as { id: string };
    const copy = await call(
      editor.cookie,
      "POST",
      `/projects/${project.id}/libraries/${library.id}/copy`,
      { prefix: "local", name: "Local", replace: false, versionId },
    );
    expect(copy.status).toBe(409);
    expect(await db.select().from(libraries).where(eq(libraries.projectId, project.id))).toEqual(
      [],
    );
    expect(await db.select().from(docs).where(eq(docs.parentDocId, project.rootDocId))).toEqual([]);
  });

  it("publishes the draft as the next version, checkpointed as it was at publish time", async () => {
    const { editor, viewer, library, componentId, workspaceId } = await libraryWithButton();
    const pending = (await (
      await call(viewer.cookie, "GET", `/libraries/${library.id}/changes`)
    ).json()) as { base: number | null; changes: { change: string; tag?: string }[] };
    expect(pending).toEqual({
      base: null,
      changes: [
        expect.objectContaining({ kind: "component", change: "added", tag: "acme-button" }),
      ],
    });

    const first = await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, {
      changelog: "First release",
    });
    expect(first.status).toBe(201);
    const v1 = (await first.json()) as { id: string; number: number; publishedBy: { id: string } };
    expect(v1).toMatchObject({ number: 1, publishedBy: { id: editor.id } });

    // Draft edits after publishing never reach the published version.
    await editStored(library.docId, editor.id, (doc) => {
      updateComponentMeta(projectDoc(doc), componentId, { name: "Primary button" }, "user");
    });
    await editStored(componentSourceDocId(library.docId, componentId), editor.id, (doc) => {
      doc.getText("css").insert(0, ":host { display: inline-block; }");
    });
    const draftAtPublish = new Y.Doc();
    const stored = await loadDocState(db, library.docId);
    if (!stored) throw new Error("Library doc not stored");
    applyStoredDoc(draftAtPublish, stored);

    const second = await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, {
      changelog: "Rename the button",
    });
    expect(second.status).toBe(201);
    const v2 = (await second.json()) as {
      id: string;
      number: number;
      changes: { change: string }[];
    };
    expect(v2.number).toBe(2);
    expect(v2.changes.map((change) => change.change)).toEqual(["changed"]);
    const history = (id: string) =>
      call(viewer.cookie, "GET", `/libraries/${library.id}/versions/${id}/changes`);
    expect(await (await history(v1.id)).json()).toEqual(pending);
    expect(await (await history(v2.id)).json()).toEqual({ base: 1, changes: v2.changes });
    expect((await history(randomUUID())).status).toBe(404);

    const [row1] = await db.select().from(libraryVersions).where(eq(libraryVersions.id, v1.id));
    const [row2] = await db.select().from(libraryVersions).where(eq(libraryVersions.id, v2.id));
    if (!row1 || !row2) throw new Error("Versions not stored");
    expect(row2).toMatchObject({
      number: 2,
      changelog: "Rename the button",
      publishedBy: editor.id,
    });
    const published2 = await checkpointDoc(row2.docCheckpointId);
    expect(Y.encodeStateVector(published2)).toEqual(Y.encodeStateVector(draftAtPublish));
    for (const key of ["meta", "tokens", "library", "imports"]) {
      expect(published2.getMap(key).toJSON()).toEqual(draftAtPublish.getMap(key).toJSON());
    }
    const published1 = projectDoc(await checkpointDoc(row1.docCheckpointId));
    expect(readComponents(published1).map((c) => c.name)).toEqual(["Button"]);

    const sources = await db
      .select()
      .from(libraryVersionSources)
      .where(eq(libraryVersionSources.versionId, v1.id));
    expect(sources.map((source) => source.componentId)).toEqual([componentId]);
    const source1 = await checkpointDoc(sources[0]?.docCheckpointId ?? "");
    expect(source1.getText("template").toJSON()).toBe("<button>Go</button>");
    expect(source1.getText("css").toJSON()).toBe("");

    const versions = (await (
      await call(viewer.cookie, "GET", `/libraries/${library.id}/versions`)
    ).json()) as { number: number; changelog: string }[];
    expect(versions.map((v) => [v.number, v.changelog])).toEqual([
      [2, "Rename the button"],
      [1, "First release"],
    ]);
    const listed = (await (
      await call(viewer.cookie, "GET", `/libraries/${library.id}`)
    ).json()) as { latestVersion: number };
    expect(listed.latestVersion).toBe(2);

    const audit = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "library.publish")));
    expect(audit.map((entry) => entry.meta)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ version: 1, added: 1 }),
        expect.objectContaining({ version: 2, changed: 1 }),
      ]),
    );

    // Nothing left to publish.
    const unchanged = (await (
      await call(editor.cookie, "GET", `/libraries/${library.id}/changes`)
    ).json()) as { base: number; changes: unknown[] };
    expect(unchanged).toEqual({ base: 2, changes: [] });
    const again = await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, {
      changelog: "",
    });
    expect(again.status).toBe(409);
    expect(await errorCode(again)).toBe("conflict");
  });

  it("numbers concurrent publishes without gaps or duplicates", async () => {
    const { editor, owner, library, componentId } = await libraryWithButton();
    const results = await Promise.all(
      [editor, owner, editor].map((who) =>
        call(who.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "" }),
      ),
    );
    expect(results.map((res) => res.status).sort()).toEqual([201, 409, 409]);
    await editStored(library.docId, editor.id, (doc) => {
      updateComponentMeta(projectDoc(doc), componentId, { category: "Actions" }, "user");
    });
    const next = await call(owner.cookie, "POST", `/libraries/${library.id}/versions`, {
      changelog: "",
    });
    expect(((await next.json()) as { number: number }).number).toBe(2);
    const rows = await db
      .select({ number: libraryVersions.number })
      .from(libraryVersions)
      .where(eq(libraryVersions.libraryId, library.id));
    expect(rows.map((row) => row.number).sort()).toEqual([1, 2]);
  });

  it("deletes a published library with its versions", async () => {
    const { editor, library } = await libraryWithButton();
    await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "" });
    expect((await call(editor.cookie, "DELETE", `/libraries/${library.id}`)).status).toBe(200);
    expect(
      await db.select().from(libraryVersions).where(eq(libraryVersions.libraryId, library.id)),
    ).toEqual([]);
  });

  /** Runs `body` while another connection holds the library row lock, then releases it. */
  const withLibraryLocked = async (libraryId: string, body: () => Promise<void>) => {
    const holder = postgres(testUrl, { max: 1 });
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const transaction = holder.begin(async (tx) => {
      await tx`select id from libraries where id = ${libraryId} for update`;
      locked();
      await released;
    });
    await isLocked;
    try {
      await body();
    } finally {
      release();
      await transaction;
      await holder.end();
    }
  };

  /** Waits until `count` sessions of the test database wait on a lock. */
  const waitForLockWaiters = async (count: number) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const rows = await admin<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity
        where datname = ${dbName} and wait_event_type = 'Lock'`;
      if ((rows[0]?.n ?? 0) >= count) return;
      await delay(25);
    }
    throw new Error(`Fewer than ${count} sessions wait on a lock`);
  };

  it("publishes the draft as it is once the lock is taken, never an older one", async () => {
    const { editor, owner, library, componentId } = await libraryWithButton();
    let first!: Promise<Response>;
    let second!: Promise<Response>;
    await withLibraryLocked(library.id, async () => {
      first = call(editor.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "A" });
      await waitForLockWaiters(1);
      // The edit lands while the first publish waits, before the second one starts.
      await editStored(library.docId, editor.id, (doc) => {
        updateComponentMeta(projectDoc(doc), componentId, { name: "Edited button" }, "user");
      });
      second = call(owner.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "B" });
      await waitForLockWaiters(2);
    });
    const statuses = [(await first).status, (await second).status].sort();
    expect(statuses).toEqual([201, 409]);
    const versions = await db
      .select()
      .from(libraryVersions)
      .where(eq(libraryVersions.libraryId, library.id));
    expect(versions).toHaveLength(1);
    const published = projectDoc(await checkpointDoc(versions[0]?.docCheckpointId ?? ""));
    expect(readComponents(published).map((c) => c.name)).toEqual(["Edited button"]);
  });

  it("reuses the checkpoints of documents unchanged since the latest version", async () => {
    const { editor, library, componentId } = await libraryWithButton();
    const first = (await (
      await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "" })
    ).json()) as { id: string };
    await editStored(library.docId, editor.id, (doc) => {
      updateComponentMeta(projectDoc(doc), componentId, { name: "Renamed" }, "user");
    });
    const second = (await (
      await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "" })
    ).json()) as { id: string };
    const sourceOf = async (versionId: string) =>
      (
        await db
          .select()
          .from(libraryVersionSources)
          .where(eq(libraryVersionSources.versionId, versionId))
      )[0]?.docCheckpointId;
    expect(await sourceOf(second.id)).toBe(await sourceOf(first.id));
    const roots = await db
      .select({ checkpoint: libraryVersions.docCheckpointId })
      .from(libraryVersions)
      .where(eq(libraryVersions.libraryId, library.id));
    expect(new Set(roots.map((row) => row.checkpoint)).size).toBe(2);
    const sourceCheckpoints = await db
      .select({ id: docCheckpoints.id })
      .from(docCheckpoints)
      .where(eq(docCheckpoints.docId, componentSourceDocId(library.docId, componentId)));
    // The initial checkpoint and the one of the first version.
    expect(sourceCheckpoints).toHaveLength(2);
  });

  it("lists token changes of the draft", async () => {
    const { editor, library } = await libraryWithButton();
    await call(editor.cookie, "POST", `/libraries/${library.id}/versions`, { changelog: "" });
    await editStored(library.docId, editor.id, (doc) => {
      const tokens = doc.getMap("tokens");
      let styles = tokens.get("textStyles");
      if (!(styles instanceof Y.Map)) {
        styles = new Y.Map();
        tokens.set("textStyles", styles);
      }
      const style = new Y.Map();
      style.set("id", "body");
      style.set("name", "Body");
      (styles as Y.Map<unknown>).set("body", style);
    });
    const pending = (await (
      await call(editor.cookie, "GET", `/libraries/${library.id}/changes`)
    ).json()) as { base: number; changes: unknown[] };
    expect(pending).toEqual({
      base: 1,
      changes: [
        { kind: "token", change: "added", type: "textStyle", id: "textStyle:body", name: "Body" },
      ],
    });
  });

  type Link = {
    libraryId: string;
    pinned: { id: string; number: number } | null;
    latest: { id: string; number: number } | null;
    componentPins: { componentId: string; number: number }[];
    updates: number;
  };
  type Linked = {
    libraryId: string;
    components: { id: string; tag: string; template: string }[];
    tokens: unknown;
  };

  const publish = async (cookie: string, libraryId: string) => {
    const res = await call(cookie, "POST", `/libraries/${libraryId}/versions`, { changelog: "" });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; number: number };
  };

  const setTemplate = (libraryDocId: string, actorId: string, componentId: string, html: string) =>
    editStored(componentSourceDocId(libraryDocId, componentId), actorId, (doc) => {
      const text = doc.getText("template");
      text.delete(0, text.length);
      text.insert(0, html);
    });

  const linkedContent = async (cookie: string, projectId: string) =>
    (await (
      await call(cookie, "GET", `/projects/${projectId}/libraries/content`)
    ).json()) as Linked[];

  it("links at the latest version and keeps rendering it after a newer publish", async () => {
    const { editor, viewer, project, library, componentId, workspaceId } =
      await libraryWithButton();
    const unpublished = await call(editor.cookie, "POST", `/projects/${project.id}/libraries`, {
      libraryId: library.id,
    });
    expect(unpublished.status).toBe(409);
    const v1 = await publish(editor.cookie, library.id);

    expect(
      (
        await call(viewer.cookie, "POST", `/projects/${project.id}/libraries`, {
          libraryId: library.id,
        })
      ).status,
    ).toBe(403);
    const linked = await call(editor.cookie, "POST", `/projects/${project.id}/libraries`, {
      libraryId: library.id,
    });
    expect(linked.status).toBe(201);
    expect((await linked.json()) as Link).toMatchObject({
      libraryId: library.id,
      pinned: { id: v1.id, number: 1 },
      latest: { number: 1 },
      updates: 0,
    });
    const twice = await call(editor.cookie, "POST", `/projects/${project.id}/libraries`, {
      libraryId: library.id,
    });
    expect(twice.status).toBe(409);
    const [audit] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.action, "library.link")));
    expect(audit).toMatchObject({
      target: project.id,
      meta: { libraryId: library.id, version: 1 },
    });

    await setTemplate(library.docId, editor.id, componentId, "<button>Buy</button>");
    const v2 = await publish(editor.cookie, library.id);

    // Viewers of the project render the pinned version.
    const content = await linkedContent(viewer.cookie, project.id);
    expect(content.map((entry) => entry.components)).toEqual([
      [
        expect.objectContaining({
          id: componentId,
          tag: "acme-button",
          template: "<button>Go</button>",
        }),
      ],
    ]);
    const [listed] = (await (
      await call(viewer.cookie, "GET", `/projects/${project.id}/libraries`)
    ).json()) as Link[];
    expect(listed).toMatchObject({ pinned: { number: 1 }, latest: { number: 2 }, updates: 1 });
    const updates = (await (
      await call(viewer.cookie, "GET", `/projects/${project.id}/libraries/${library.id}/updates`)
    ).json()) as {
      versions: { number: number }[];
      changes: {
        id: string;
        change: string;
        before: { template: string };
        after: { template: string };
      }[];
    };
    expect(updates.versions.map((version) => version.number)).toEqual([2]);
    expect(
      updates.changes.map((change) => [
        change.id,
        change.change,
        change.before.template,
        change.after.template,
      ]),
    ).toEqual([[componentId, "changed", "<button>Go</button>", "<button>Buy</button>"]]);

    // Accept all moves the pin; the next render reads the new version.
    expect(
      (
        await call(viewer.cookie, "PUT", `/projects/${project.id}/libraries/${library.id}/pin`, {
          versionId: v2.id,
        })
      ).status,
    ).toBe(403);
    const accepted = await call(
      editor.cookie,
      "PUT",
      `/projects/${project.id}/libraries/${library.id}/pin`,
      { versionId: v2.id },
    );
    expect(((await accepted.json()) as Link).updates).toBe(0);
    const [after] = await linkedContent(viewer.cookie, project.id);
    expect(after?.components[0]?.template).toBe("<button>Buy</button>");

    // Only the project's own workspace libraries link; outsiders see nothing.
    const outsider = await signIn();
    expect(
      (await call(outsider.cookie, "GET", `/projects/${project.id}/libraries/content`)).status,
    ).toBe(403);
    const elsewhere = await setup();
    const foreign = await call(
      elsewhere.owner.cookie,
      "POST",
      `/projects/${elsewhere.project.id}/libraries`,
      { libraryId: library.id },
    );
    expect(foreign.status).toBe(403);
  });

  it("accepts updates one component at a time, then moves the link when none is left", async () => {
    const { editor, project, library, componentId } = await libraryWithButton();
    const second = newId<"ComponentId">();
    await call(editor.cookie, "POST", `/libraries/${library.id}/components`, {
      componentId: second,
    });
    await editStored(library.docId, editor.id, (doc) => {
      createComponent(
        projectDoc(doc),
        { id: second, tag: "acme-badge", name: "Badge", slots: [{ name: "" }] },
        {},
        "user",
      );
    });
    await setTemplate(library.docId, editor.id, second, "<span>New</span>");
    await publish(editor.cookie, library.id);
    await call(editor.cookie, "POST", `/projects/${project.id}/libraries`, {
      libraryId: library.id,
    });
    await setTemplate(library.docId, editor.id, componentId, "<button>Buy</button>");
    await setTemplate(library.docId, editor.id, second, "<span>Sale</span>");
    const v2 = await publish(editor.cookie, library.id);

    const one = await call(
      editor.cookie,
      "POST",
      `/projects/${project.id}/libraries/${library.id}/components/${componentId}/accept`,
    );
    expect(one.status).toBe(200);
    expect((await one.json()) as Link).toMatchObject({
      pinned: { number: 1 },
      componentPins: [{ componentId, number: 2 }],
      updates: 1,
    });
    const [mixed] = await linkedContent(editor.cookie, project.id);
    expect(
      Object.fromEntries((mixed?.components ?? []).map((entry) => [entry.tag, entry.template])),
    ).toEqual({ "acme-button": "<button>Buy</button>", "acme-badge": "<span>New</span>" });

    const last = await call(
      editor.cookie,
      "POST",
      `/projects/${project.id}/libraries/${library.id}/components/${second}/accept`,
    );
    expect((await last.json()) as Link).toMatchObject({
      pinned: { id: v2.id, number: 2 },
      componentPins: [],
      updates: 0,
    });
    expect(
      await db
        .select()
        .from(projectLibraryComponentPins)
        .where(eq(projectLibraryComponentPins.projectId, project.id)),
    ).toEqual([]);
    const unknown = await call(
      editor.cookie,
      "POST",
      `/projects/${project.id}/libraries/${library.id}/components/${newId<"ComponentId">()}/accept`,
    );
    expect(unknown.status).toBe(404);
  });

  it("keeps a pinned component after deletion until its removal is accepted", async () => {
    const { editor, viewer, project, library, componentId } = await libraryWithButton();
    const links = `/projects/${project.id}/libraries`;
    const link = `${links}/${library.id}`;
    const accept = `${link}/components/${componentId}/accept`;
    await publish(editor.cookie, library.id);
    expect((await call(editor.cookie, "POST", links, { libraryId: library.id })).status).toBe(201);

    // A second pending change keeps the library pinned to v1 throughout.
    const badge = newId<"ComponentId">();
    await call(editor.cookie, "POST", `/libraries/${library.id}/components`, {
      componentId: badge,
    });
    await editStored(library.docId, editor.id, (doc) => {
      createComponent(projectDoc(doc), { id: badge, tag: "acme-badge", name: "Badge" }, {}, "user");
    });
    await setTemplate(library.docId, editor.id, componentId, "<button>Buy</button>");
    await publish(editor.cookie, library.id);
    expect((await call(viewer.cookie, "DELETE", link)).status).toBe(403);
    expect((await call(viewer.cookie, "POST", accept)).status).toBe(403);
    const pinned = await call(editor.cookie, "POST", accept);
    expect(await pinned.json()).toMatchObject({
      pinned: { number: 1 },
      componentPins: [{ componentId, number: 2 }],
      updates: 1,
    });

    await editStored(library.docId, editor.id, (doc) => {
      projectDoc(doc).library.record("components")!.y.delete(componentId);
    });
    await publish(editor.cookie, library.id);
    const [before] = await linkedContent(viewer.cookie, project.id);
    expect(before?.components).toEqual([
      expect.objectContaining({ id: componentId, template: "<button>Buy</button>" }),
    ]);
    const updates = await call(viewer.cookie, "GET", `${link}/updates`);
    const { changes } = (await updates.json()) as { changes: { id: string }[] };
    expect(changes.find((change) => change.id === componentId)).toMatchObject({
      change: "removed",
      before: { template: "<button>Buy</button>" },
      after: null,
    });
    const removed = await call(editor.cookie, "POST", accept);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      pinned: { number: 1 },
      componentPins: [{ componentId, number: 3 }],
      updates: 1,
    });
    const [after] = await linkedContent(viewer.cookie, project.id);
    expect(after?.components).toEqual([]);
  });

  it("discovers and manages published libraries through MCP with the credential owner's rights", async () => {
    const { editor, viewer, workspaceId, project, library, componentId } =
      await libraryWithButton();
    const registry = new ToolRegistry();
    registerLibraryReads(registry, { apiUrl: base });
    registerLibraryWrites(registry, { apiUrl: base });
    const resource = "https://mcp.example/mcp";
    const verifier = createCredentialVerifier({
      db,
      redis,
      lookup: (database, secret, now) => findMcpCredential(database, secret, resource, now),
    });
    const server = createServer({
      registry,
      authenticate: createBearerAuthenticate({ resource, verifier }),
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const client = new Client({ name: "test", version: "1.0.0" });
    const issue = async (userId: string) => {
      const { secret, hash, prefix } = generateApiToken();
      await db
        .insert(apiTokens)
        .values({ userId, workspaceId, hash, prefix, name: "Design", scopes: ["read", "write"] });
      return secret;
    };
    const target = { projectId: project.id, libraryId: library.id };
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing MCP port");
      const token = await issue(editor.id);
      await client.connect(
        new StreamableHTTPClientTransport(
          new URL("http://127.0.0.1:" + String(address.port) + MCP_PATH),
          {
            requestInit: { headers: { authorization: "Bearer " + token } },
          },
        ),
      );
      const tool = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name: "library." + name, arguments: args });
        expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
        return result.structuredContent;
      };
      const direct = (secret: string, name: string, args: Record<string, unknown>) =>
        fetch(base + "/agent-api/library." + name, {
          method: "POST",
          headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
          body: JSON.stringify(args),
        });
      const guest = await signIn();
      await db.insert(projectGuests).values({
        projectId: project.id,
        userId: guest.id,
        invitedBy: editor.id,
        permission: "edit",
      });
      expect((await direct(await issue(guest.id), "list", {})).status).toBe(401);
      const first = await publish(editor.cookie, library.id);
      expect(await tool("list", {})).toMatchObject({
        libraries: [{ id: library.id, latestVersion: 1, hasDraftChanges: null, linkedProjects: 0 }],
      });
      expect((await direct(await issue(viewer.id), "link", target)).status).toBe(403);
      expect(
        (await direct(token, "get", { libraryId: library.id, include: ["changes"] })).status,
      ).toBe(403);
      const other = (await (
        await call(editor.cookie, "POST", "/workspaces", { name: "Other" })
      ).json()) as { id: string };
      const foreign = (await (
        await createLibrary(editor.cookie, other.id, { name: "Foreign", prefix: "foreign" })
      ).json()) as Library;
      expect((await direct(token, "link", { ...target, libraryId: foreign.id })).status).toBe(403);
      expect(await tool("link", target)).toMatchObject({
        following: false,
        pinned: { id: first.id, number: 1 },
      });
      expect(await tool("pin", { ...target, versionId: null })).toMatchObject({ following: true });
      await setTemplate(library.docId, editor.id, componentId, "<button>Published</button>");
      await editStored(library.docId, editor.id, (doc) => {
        const root = projectDoc(doc);
        const [button] = readComponents(root);
        if (!button) throw new Error("Missing button");
        writeComponent(root, { ...button, tag: "acme-action" }, "user");
      });
      const second = await publish(editor.cookie, library.id);
      await setTemplate(library.docId, editor.id, componentId, "private draft");
      expect(await tool("updates", target)).toMatchObject({
        updates: { following: true, pinned: { id: second.id, number: 2 }, changes: [] },
      });
      expect(await tool("pin", { ...target, versionId: first.id })).toMatchObject({
        following: false,
        updates: 1,
      });
      const detail = await tool("get", { libraryId: library.id, include: ["versions"] });
      expect(detail).toMatchObject({
        versions: [{ id: second.id }, { id: first.id }],
        linkedProjects: 1,
        hasDraftChanges: null,
      });
      expect(detail).not.toHaveProperty("docId");
      const local = newId<"ComponentId">();
      const sourceId = componentSourceDocId(project.rootDocId, local);
      await call(editor.cookie, "POST", `/projects/${project.id}/components`, {
        componentId: local,
        source: { template: "<acme-button>Go</acme-button>", css: "", js: "" },
      });
      await editStored(project.rootDocId, editor.id, (doc) => {
        const root = projectDoc(doc);
        createComponent(
          root,
          { id: local, tag: root.library.get("prefix") + "-toolbar", name: "Toolbar" },
          {},
          "user",
        );
      });
      const template = async () => {
        const state = await loadDocState(db, sourceId);
        if (!state) throw new Error("Missing template");
        const doc = new Y.Doc();
        applyStoredDoc(doc, state);
        return doc.getText("template").toJSON();
      };
      const changes = await tool("updates", target);
      expect(changes).toMatchObject({
        usage: { instances: 1 },
        updates: {
          changes: [{ id: componentId, after: { template: "<button>Published</button>" } }],
        },
      });
      expect(JSON.stringify(changes)).not.toContain("private draft");
      expect(await tool("acceptUpdate", { ...target, componentId })).toEqual({});
      expect(await tool("updates", target)).toMatchObject({
        updates: { changes: [], pinned: { id: second.id, number: 2 } },
      });
      expect(await template()).toBe("<acme-action>Go</acme-action>");
      const copy = {
        ...target,
        versionId: second.id,
        options: { prefix: "acme-local", name: "Local", replace: true },
      };
      expect(await tool("copy", { ...copy, preview: true })).toMatchObject({
        copied: null,
        replacedInstances: 0,
        preview: { components: 1, instances: 1 },
      });
      expect(
        await db.select().from(libraries).where(eq(libraries.projectId, project.id)),
      ).toHaveLength(0);
      expect(await template()).toBe("<acme-action>Go</acme-action>");
      expect(await tool("copy", copy)).toMatchObject({
        copied: expect.any(String) as string,
        replacedInstances: 1,
      });
      expect(await template()).toBe("<acme-local-action>Go</acme-local-action>");
      await tool("link", target);
      expect((await direct(token, "copy", copy)).status).toBe(409);
      expect(await tool("unlink", target)).toEqual({});
      const rows = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.target, project.id), eq(auditLog.actorKind, "agent")));
      expect(rows).toHaveLength(7);
      expect(rows.every((row) => row.actorId === editor.id)).toBe(true);
    } finally {
      await client.close();
      server.close();
    }
  });

  it("authors a live draft through MCP and only exposes pinned publications to projects", async () => {
    const { editor, viewer, owner, workspaceId, project } = await setup();
    const resource = "https://mcp.example/mcp";
    const authenticate = createBearerAuthenticate({
      resource,
      clientKey: () => "test",
      verifier: createCredentialVerifier({
        db,
        redis,
        lookup: (database, secret, now) => findMcpCredential(database, secret, resource, now),
      }),
    });
    const issue = async (userId: string, scopes: string[]) => {
      const { secret, hash, prefix } = generateApiToken();
      await db
        .insert(apiTokens)
        .values({ userId, workspaceId, hash, prefix, name: "Design", scopes });
      return authenticate({ headers: { authorization: "Bearer " + secret } } as IncomingMessage);
    };
    const author = await issue(editor.id, ["read", "library", "lock", "write"]);
    const publisher = await issue(owner.id, ["read", "libraryPublish"]);
    const reader = await issue(viewer.id, ["read", "library", "libraryPublish"]);
    const editorPublisher = await issue(editor.id, ["libraryPublish"]);
    const { registry, stop, flush } = await startLibraryTools(db, redis, testUrl, redisUrl, base);
    const run = async (
      name: string,
      args: Record<string, unknown>,
      actor: McpActor = author,
      code?: string,
    ) => {
      const result = await registry.call(name, args, actor);
      if (code) expect(result.structuredContent).toMatchObject({ code });
      else expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      return result.structuredContent as Record<string, unknown>;
    };
    try {
      const libraryId = String(
        (await run("library.create", { name: "Studio", prefix: "studio" }))?.libraryId,
      );
      const target = { libraryId };
      await run("library.update", { ...target, name: "Kit" });
      await run("library.get", { ...target, draft: true }, reader, "forbidden");
      await run("library.update", { ...target, name: "Denied" }, publisher, "forbidden");
      await run("library.publish", target, reader, "forbidden");
      const componentId = String(
        (
          await run("library.addComponent", {
            ...target,
            name: "Card",
            tag: "studio-card",
            sources: { template: "<slot></slot>" },
          })
        )?.componentId,
      );
      const master = { ...target, componentId };
      const red = "article { color: red }",
        blue = "article { color: blue }";
      await run("component.update", { ...master, sources: { css: red } });
      await run("component.updateMeta", { ...master, name: "Panel" });
      await run("tokens.update", {
        ...target,
        operation: { action: "collection.create", name: "Brand" },
      });
      expect(await run("tokens.get", target)).toMatchObject({ collections: [{ name: "Brand" }] });
      await flush();
      expect(await run("library.get", { ...target, draft: true })).toMatchObject({
        draft: { prefix: "studio" },
      });
      await run("library.publish", target, author, "forbidden");
      const first = await run("library.publish", { ...target, notes: "" }, publisher);
      expect(first).toMatchObject({ number: 1 });
      await run("library.publish", target, publisher, "conflict");
      const link = { ...target, projectId: project.id };
      await run("library.link", link);
      await run("library.pin", { ...link, versionId: first?.versionId });
      await run("library.delete", target, author, "conflict");
      const pageId = newId<"PageId">();
      const sourceDocId = DocId.parse(randomUUID());
      await db.insert(docs).values({
        id: sourceDocId,
        kind: "page",
        ownerId: project.id,
        parentDocId: project.rootDocId,
      });
      await editStored(project.rootDocId, editor.id, (doc) =>
        addPage(
          projectDoc(doc),
          {
            id: pageId,
            sourceDocId,
            name: "Screen",
            kind: "screen",
            deterministic: true,
            meta: { tags: [] },
            datasets: {},
            attachments: [],
          },
          "user",
        ),
      );
      await editStored(sourceDocId, editor.id, (doc) =>
        doc.getText("html").insert(0, '<studio-card data-vid="12345678"></studio-card>'),
      );
      const projectMaster = { projectId: project.id, library: libraryId, componentId };
      await run(
        "component.update",
        { ...projectMaster, sources: { css: "" } },
        author,
        "forbidden",
      );
      await run("component.update", {
        ...master,
        sources: { css: blue },
        instance: { projectId: project.id, pageId, vid: "12345678" },
        onInstanceEdit: "apply",
      });
      await flush();
      expect(await run("component.get", master)).toMatchObject({ source: { css: blue } });
      const pinned = { component: { name: "Panel" }, source: { css: red } };
      expect(await run("component.get", projectMaster)).toMatchObject(pinned);
      expect(await run("library.publish", target, publisher)).toMatchObject({ number: 2 });
      expect(await run("library.get", { ...target, include: ["versions"] })).toMatchObject({
        versions: [
          { number: 2, changelog: "studio-card: changed" },
          { number: 1, changelog: "" },
        ],
      });
      expect(await run("component.get", projectMaster)).toMatchObject(pinned);
      await run("library.pin", { ...link, versionId: null });
      expect(await run("component.get", projectMaster)).toMatchObject({ source: { css: blue } });
      const audit = await db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.target, libraryId), eq(auditLog.action, "library.publish")));
      expect(audit).toHaveLength(2);
      await db
        .update(workspaceMembers)
        .set({ role: "viewer" })
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, editor.id),
          ),
        );
      await run("component.update", { ...master, sources: { css: red } }, author, "forbidden");
      await run("library.publish", target, editorPublisher, "forbidden");
      await run("library.get", { ...target, draft: true }, author, "forbidden");
      expect(audit.every((row) => row.actorKind === "agent" && row.actorId === owner.id)).toBe(
        true,
      );
    } finally {
      await stop();
    }
  });

  it("counts the instances in use before unlinking", async () => {
    const { editor, project, library } = await libraryWithButton();
    await publish(editor.cookie, library.id);
    await call(editor.cookie, "POST", `/projects/${project.id}/libraries`, {
      libraryId: library.id,
    });
    const card = newId<"ComponentId">();
    await call(editor.cookie, "POST", `/projects/${project.id}/components`, {
      componentId: card,
      source: {
        template: "<acme-button>Go</acme-button><acme-button></acme-button>",
        css: "",
        js: "",
      },
    });
    await editStored(project.rootDocId, editor.id, (doc) => {
      createComponent(projectDoc(doc), { id: card, tag: "app-card", name: "Card" }, {}, "user");
    });
    const usage = await call(
      editor.cookie,
      "GET",
      `/projects/${project.id}/libraries/${library.id}/usage`,
    );
    expect(await usage.json()).toEqual({ instances: 2 });

    expect(
      (await call(editor.cookie, "DELETE", `/projects/${project.id}/libraries/${library.id}`))
        .status,
    ).toBe(204);
    expect(await linkedContent(editor.cookie, project.id)).toEqual([]);
    expect(
      (await call(editor.cookie, "DELETE", `/projects/${project.id}/libraries/${library.id}`))
        .status,
    ).toBe(404);
  });

  it("never links a library being deleted, nor deletes one being linked", async () => {
    const { editor, project, library } = await libraryWithButton();
    await publish(editor.cookie, library.id);

    // A delete holds the row: the link waits for it, then finds no library.
    const holder = postgres(testUrl, { max: 1 });
    let linking!: Promise<Response>;
    await holder.begin(async (tx) => {
      await tx`select id from libraries where id = ${library.id} for update`;
      linking = call(editor.cookie, "POST", `/projects/${project.id}/libraries`, {
        libraryId: library.id,
      });
      await waitForLockWaiters(1);
      await tx`delete from libraries where id = ${library.id}`;
    });
    await holder.end();
    const refused = await linking;
    expect(refused.status).toBe(404);
    expect(
      await db
        .select()
        .from(projectLibraryLinks)
        .where(eq(projectLibraryLinks.projectId, project.id)),
    ).toEqual([]);

    // A link in progress holds the row (shared): the delete waits for it, then sees the link.
    const other = await libraryWithButton();
    await publish(other.editor.cookie, other.library.id);
    const linker = postgres(testUrl, { max: 1 });
    let deleting!: Promise<Response>;
    await linker.begin(async (tx) => {
      await tx`select id from libraries where id = ${other.library.id} for share`;
      await tx`insert into project_library_links (project_id, library_id)
        values (${other.project.id}, ${other.library.id})`;
      deleting = call(other.editor.cookie, "DELETE", `/libraries/${other.library.id}`);
      await waitForLockWaiters(1);
    });
    await linker.end();
    const conflict = await deleting;
    expect(conflict.status).toBe(409);
  });

  it("refuses outsiders, removed members and project-only users", async () => {
    const { owner, editor, project, library } = await libraryWithButton();
    const outsider = await signIn();
    const other = (await (
      await call(outsider.cookie, "POST", "/workspaces", { name: "Elsewhere" })
    ).json()) as { id: string };
    const guest = await signIn();
    expect(
      (
        await call(owner.cookie, "POST", `/projects/${project.id}/guests`, {
          email: guest.email,
          permission: "edit",
        })
      ).status,
    ).toBe(201);
    const remove = await call(
      owner.cookie,
      "DELETE",
      `/workspaces/${library.workspaceId}/members/${editor.id}`,
    );
    expect(remove.status).toBe(204);

    for (const who of [outsider, guest, editor]) {
      for (const [method, path, body] of [
        ["GET", `/libraries/${library.id}`, undefined],
        ["GET", `/workspaces/${library.workspaceId}/libraries`, undefined],
        ["GET", `/libraries/${library.id}/changes`, undefined],
        ["PATCH", `/libraries/${library.id}`, { name: "Mine" }],
        ["POST", `/libraries/${library.id}/versions`, { changelog: "" }],
        ["POST", `/libraries/${library.id}/components`, { componentId: newId<"ComponentId">() }],
      ] as const) {
        const res = await call(who.cookie, method, path, body);
        expect(res.status, `${method} ${path}`).toBe(403);
      }
    }
    // An admin of another workspace cannot reach it through their own workspace either.
    const crossed = await call(outsider.cookie, "GET", `/workspaces/${other.id}/libraries`);
    expect(((await crossed.json()) as unknown[]).length).toBe(0);
  });
});
