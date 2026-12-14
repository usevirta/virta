import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runExport } from "@virta/export";
import { Action, addPage, createPageSourceDoc, DocId, SnapshotId, Vid } from "@virta/schema";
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
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { ObjectStorage, storageEnvShape } from "@virta/schema/storage";
import { readTokenSet } from "@virta/tokens";
import { chromium } from "playwright";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { captureFrame } from "../render/headless";
import { agentResources } from "./agent-export";
import { captureInput, frameThumbnail, prepareCapture } from "./frame-thumbnail";
import { renderProject } from "./render-png";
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
    const engine = await readFile(resolve(root, "packages/runtime/dist/snapshot.js"));
    const version = (bytes: Buffer) =>
      createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const resources = new Map([
      [origin + "/runtime/" + version(runtime) + ".js", runtime],
      [origin + "/runtime/snapshot/" + version(engine) + ".js", engine],
    ]);
    vi.stubGlobal(
      "fetch",
      vi.fn((url: URL | string) => {
        if (String(url) === origin + "/runtime/manifest.json")
          return Promise.resolve(
            Response.json({ version: input.runtimeVersion, snapshotEngine: input.snapshotEngine }),
          );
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
      snapshotEngine: {
        version: version(engine),
        integrity: "sha384-" + createHash("sha384").update(engine).digest("base64"),
      },
      source: {
        html: '<input type="checkbox" aria-label="Show" data-vid="aaaaaaaa"><div data-vid="cccccccc"><span data-vid="dddddddd"></span></div><img src="https://blocked.example/pixel"><img src="https://render.example/private">',
        css: "div{height:80px;background:red}input:checked+div{background:blue;height:81px}",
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
  it.each([false, true])(
    "renders a coloured blob iframe only with allowFrames enabled (%s)",
    async (allowFrames) => {
      const db = createDb(process.env["DATABASE_URL"]!);
      const node = frame("frame0000001", { viewport: { width: 120, height: 100 } });
      const project = projectWith([node]);
      try {
        const { input, viewport, assets } = await prepareCapture(
          db,
          origin,
          { kid: "test", secret: "x".repeat(32) },
          { projectId: randomUUID(), workspaceId: randomUUID() },
          project,
          {
            id: node.pageId,
            name: "Embed",
            sourceDocId: DocId.parse(randomUUID()),
            meta: { tags: [] },
            attachments: [],
            datasets: {},
            kind: "screen",
            deterministic: false,
            allowFrames,
          },
          node,
          {
            html: '<iframe width="120" height="100"></iframe>',
            css: "body{margin:0;background:white}iframe{border:0}",
            managedCss: "",
            js: `const blob = new Blob(['<body style="background:#00ff00">'], {type: "text/html"});
            document.querySelector("iframe").src = URL.createObjectURL(blob);`,
          },
          readTokenSet(project).tokens,
          { componentDocIds: [] },
        );
        const { png, error } = await captureFrame(captureInput(input, viewport, assets));
        expect(error).toBeNull();
        const pixel = await sharp(png)
          .extract({ left: 60, top: 50, width: 1, height: 1 })
          .removeAlpha()
          .raw()
          .toBuffer();
        // A blocked frame shows the browser's grey error page, never the child's colour.
        if (allowFrames) expect([...pixel]).toEqual([0, 255, 0]);
        else expect([...pixel]).not.toEqual([0, 255, 0]);
      } finally {
        project.doc.destroy();
        await db.$client.end();
      }
    },
  );
  it("exports a PNG for each versioned frame, including replayed states", async () => {
    const db = createDb(process.env["DATABASE_URL"]!);
    const viewport = { width: 120, height: 100, breakpointId: "desktop" };
    const normal = frame("frame0000001", { viewport });
    const snapshotId = SnapshotId.parse("snap00000001");
    const project = projectWith([normal, frame("frame0000002", { viewport, snapshotId })]);
    const source = createPageSourceDoc(input.source, "system");
    try {
      const sourceDocId = DocId.parse(randomUUID());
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
      project.snapshots.set(
        snapshotId,
        {
          id: snapshotId,
          pageId: normal.pageId,
          name: "Checked",
          actions: [Action.parse({ t: "check", target: { vid: "aaaaaaaa" }, checked: true })],
        },
        "system",
      );
      const resources = await agentResources(
        db,
        origin,
        { kid: "test", secret: "x".repeat(32) },
        { projectId: randomUUID(), workspaceId: randomUUID() },
        false,
      );
      const { tree } = await runExport(
        {
          ...resources,
          root: { docId: randomUUID(), state: Y.encodeStateAsUpdate(project.doc) },
          sources: new Map([[sourceDocId, Y.encodeStateAsUpdate(source)]]),
        },
        { profile: "agent" },
      );
      expect([...tree.keys()].filter((path) => path.endsWith(".png"))).toHaveLength(2);
      for (const [state, color] of [
        ["default", [255, 0, 0]],
        ["checked", [0, 0, 255]],
      ] as const) {
        const png = tree.get(`design/screens/form__${state}__desktop.png`);
        if (!(png instanceof Uint8Array)) throw new Error("Missing frame PNG");
        const image = sharp(png);
        expect(await image.metadata()).toMatchObject({ width: 120, height: 100, format: "png" });
        expect([
          ...(await image
            .extract({ left: 60, top: 50, width: 1, height: 1 })
            .removeAlpha()
            .raw()
            .toBuffer()),
        ]).toEqual(color);
      }
    } finally {
      source.destroy();
      project.doc.destroy();
      await db.$client.end();
    }
  }, 60000);
  it("renders stored frames at their viewport, reuses hash hits and records failed replays", async () => {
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
      const normal = frame("frame0000001", { viewport, x: 500 });
      const good = frame("frame0000002", {
        viewport,
        snapshotId: SnapshotId.parse("snap00000001"),
      });
      const broken = frame("frame0000003", {
        x: 1000,
        viewport,
        snapshotId: SnapshotId.parse("snap00000002"),
      });
      const project = projectWith([normal, good, broken]);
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
      for (const [snapshotId, vid] of [
        [good.snapshotId!, "aaaaaaaa"],
        [broken.snapshotId!, "bbbbbbbb"],
      ] as const) {
        project.snapshots.set(
          snapshotId,
          {
            id: snapshotId,
            pageId: normal.pageId,
            name: "Checked",
            actions: [Action.parse({ t: "check", target: { vid }, checked: true })],
          },
          "system",
        );
      }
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
      for (const { id } of [normal, good, broken]) await render(id);

      const target = { pageId: good.pageId, snapshotId: good.snapshotId, viewport };
      const key = { kid: "test", secret: "x".repeat(32) };
      const candidate = {
        kind: "snapshot.replay" as const,
        pageId: good.pageId,
        snapshotId: good.snapshotId!,
      };
      expect(
        await renderProject(db, origin, key, {
          projectId,
          expiresAt: Date.now() + 30000,
          requestId: randomUUID(),
          request: {
            ...candidate,
            actions: [],
            preset: { kind: "checked", target: { vid: Vid.parse("aaaaaaaa") } },
          },
        }),
      ).toMatchObject({
        repairs: [],
        failedActionIndex: null,
        presetAction: { t: "check", checked: true, target: { vid: "aaaaaaaa" } },
      });
      expect(
        await renderProject(db, origin, key, {
          projectId,
          expiresAt: Date.now() + 30000,
          requestId: randomUUID(),
          request: {
            ...candidate,
            actions: [
              Action.parse({ t: "click", target: { vid: "gone0000", fallback: { css: "input" } } }),
              Action.parse({ t: "click", target: { vid: "bbbbbbbb" } }),
            ],
          },
        }),
      ).toEqual({ repairs: [{ actionIndex: 0, proposedVid: "aaaaaaaa" }], failedActionIndex: 1 });
      const job = { projectId, requestId: randomUUID(), expiresAt: Date.now() + 30000 };
      const dom = await renderProject(db, origin, key, {
        ...job,
        request: { ...target, kind: "page.dom" },
      });
      expect(dom).toMatchObject({
        truncated: false,
        nodes: [
          { vid: "aaaaaaaa", name: "Show", role: "checkbox" },
          { vid: "cccccccc", rect: { height: 81 } },
          { vid: "dddddddd", parent: 1 },
        ],
      });
      if (!("nodes" in dom)) throw new Error("Missing DOM");
      for (const { rect } of dom.nodes) {
        expect(Object.values(rect).every(Number.isFinite)).toBe(true);
      }
      for (const request of [
        { ...target, kind: "page.render" },
        { kind: "board.render", boardId: BOARD, nodeId: good.id },
      ] as const) {
        const result = await renderProject(db, origin, key, { ...job, request });
        if (!("png" in result)) throw new Error(JSON.stringify(result));
        const png = sharp(Buffer.from(result.png, "base64"));
        const size = request.kind === "page.render" ? viewport : { width: good.w, height: good.h };
        expect(await png.metadata()).toMatchObject({ ...size, format: "png" });
        expect([
          ...(await png
            .extract({ left: size.width / 2, top: size.height / 2, width: 1, height: 1 })
            .removeAlpha()
            .raw()
            .toBuffer()),
        ]).toEqual([0, 0, 255]);
      }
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
      expect(await read(good.id)).toEqual({ error: null, pixel: [0, 0, 255] });
      expect((await read(broken.id)).error).toBeTruthy();
      expect(unexpectedRequests).toEqual([]);
      const upload = vi.spyOn(storage, "put");
      try {
        await render(good.id);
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
