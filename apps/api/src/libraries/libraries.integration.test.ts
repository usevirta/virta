import "reflect-metadata";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Test } from "@nestjs/testing";
import {
  componentSourceDocId,
  createComponent,
  newId,
  projectDoc,
  readComponents,
  updateComponentMeta,
} from "@virta/schema";
import {
  applyStoredDoc,
  auditLog,
  createDb,
  docCheckpoints,
  docs,
  docUpdates,
  libraries,
  libraryVersions,
  libraryVersionSources,
  loadDocState,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { AppModule } from "../app.module";
import { configureHttp } from "../common/http";
import { CONFIG, loadConfig } from "../config/config";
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
