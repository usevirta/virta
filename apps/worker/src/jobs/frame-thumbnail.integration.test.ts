import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { addPage, createPageSourceDoc, DocId } from "@virta/schema";
import {
  createDb,
  migrateDb,
  users,
  workspaces,
  projects,
  docs,
  docCheckpoints,
  frameThumbnails,
} from "@virta/schema/db";
import { frame, projectWith } from "@virta/schema/ops/test-utils";
import { ObjectStorage, storageEnvShape } from "@virta/schema/storage";
import { chromium } from "playwright";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { frameThumbnail } from "./frame-thumbnail";
import { readAll } from "./sanitize-svg";
import type { ComposeEditorFrameInput } from "@virta/render";

const root = resolve(import.meta.dirname, "../../../..");
const origin = "https://render.example";
const executable = process.env["CHROMIUM_EXECUTABLE_PATH"] ?? chromium.executablePath();
describe.skipIf(!existsSync(executable))("Chromium frame thumbnails", () => {
  let storage: ObjectStorage;
  let input: ComposeEditorFrameInput;
  const keys: string[] = [];
  const unexpectedRequests: string[] = [];

  beforeAll(async () => {
    process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
    storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
    vi.stubEnv("CHROMIUM_EXECUTABLE_PATH", executable);
    const runtime = await readFile(resolve(root, "packages/runtime/dist/index.js"));
    const version = (bytes: Buffer) =>
      createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const resources = new Map([[origin + "/runtime/" + version(runtime) + ".js", runtime]]);
    vi.stubGlobal(
      "fetch",
      vi.fn((url: URL | string) => {
        if (String(url) === origin + "/runtime/manifest.json")
          return Promise.resolve(Response.json({ version: input.runtimeVersion }));
        const bytes = resources.get(String(url));
        if (!bytes) {
          unexpectedRequests.push(String(url));
          throw new Error("Unexpected render request");
        }
        return Promise.resolve(
          new Response(bytes.toString(), { headers: { "content-type": "text/javascript" } }),
        );
      }),
    );
    input = {
      mode: "editor",
      renderOrigin: origin,
      runtimeVersion: version(runtime),
      source: {
        html: '<input type="checkbox" data-vid="aaaaaaaa"><div></div><img src="https://blocked.example/pixel"><img src="https://render.example/private">',
        css: "div{height:80px;background:red}input:checked+div{background:blue}",
        managedCss: "",
        js: "",
      },
    };
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    try {
      for (const key of keys) await storage.delete(key);
    } finally {
      storage?.close();
    }
  });
  it("renders stored frames at their viewport and reuses hash hits", async () => {
    const dbUrl = new URL(process.env["DATABASE_URL"]!);
    const admin = createDb(dbUrl.href);
    const dbName = "virta_test_" + randomUUID().replaceAll("-", "");
    await admin.$client.query(`CREATE DATABASE "${dbName}"`);
    dbUrl.pathname = "/" + dbName;
    const db = createDb(dbUrl.href);
    try {
      await migrateDb(db);
      const projectId = randomUUID(),
        rootDocId = randomUUID(),
        workspaceId = randomUUID(),
        userId = randomUUID();
      const sourceDocId = DocId.parse(randomUUID());
      await db.insert(users).values({ id: userId, email: userId + "@example.com", name: "Editor" });
      await db.insert(workspaces).values({ id: workspaceId, name: "Studio", slug: workspaceId });
      await db
        .insert(projects)
        .values({ id: projectId, workspaceId, createdBy: userId, name: "Page", slug: "page" });
      await db.insert(docs).values({ id: rootDocId, kind: "project", ownerId: projectId });
      await db
        .insert(docs)
        .values({ id: sourceDocId, parentDocId: rootDocId, kind: "page", ownerId: projectId });
      const viewport = { width: 120, height: 100 };
      const normal = frame("frame0000001", { viewport });
      const project = projectWith([normal]);
      addPage(
        project,
        {
          id: normal.pageId,
          name: "Form",
          sourceDocId,
          meta: { tags: [] },
          attachments: [],
          datasets: {},
          kind: "screen",
          deterministic: false,
        },
        "system",
      );
      const source = createPageSourceDoc(input.source, "system");
      await db.insert(docCheckpoints).values([
        {
          docId: rootDocId,
          state: Buffer.from(Y.encodeStateAsUpdate(project.doc)),
          uptoUpdateId: 0n,
        },
        { docId: sourceDocId, state: Buffer.from(Y.encodeStateAsUpdate(source)), uptoUpdateId: 0n },
      ]);
      source.destroy();
      project.doc.destroy();
      const render = (frameId: typeof normal.id) =>
        frameThumbnail(
          db,
          storage,
          origin,
          { kid: "test", secret: "x".repeat(32) },
          { rootDocId, frameId },
        );
      for (const { id } of [normal]) await render(id);
      const rows = await db.select().from(frameThumbnails);
      for (const row of rows) if (row.objectKey) keys.push(row.objectKey);
      const read = async (id: string) => {
        const row = rows.find((item) => item.frameId === id);
        if (!row?.objectKey) throw new Error("Missing stored thumbnail");
        const stream = await storage.get(row.objectKey);
        if (!stream) throw new Error("Missing PNG");
        const bytes = await readAll(stream);
        expect(await sharp(bytes).metadata()).toMatchObject({
          width: 120,
          height: 100,
          format: "png",
        });
        return {
          error: row.renderError,
          pixel: [
            ...(await sharp(bytes)
              .extract({ left: 60, top: 50, width: 1, height: 1 })
              .removeAlpha()
              .raw()
              .toBuffer()),
          ],
        };
      };
      expect(await read(normal.id)).toEqual({ error: null, pixel: [255, 0, 0] });
      expect(unexpectedRequests).toEqual([]);
      const upload = vi.spyOn(storage, "put");
      try {
        await render(normal.id);
        expect(upload).not.toHaveBeenCalled();
      } finally {
        upload.mockRestore();
      }
    } finally {
      await db.$client.end();
      await admin.$client.query(`DROP DATABASE "${dbName}" WITH (FORCE)`);
      await admin.$client.end();
    }
  }, 120_000);
});
