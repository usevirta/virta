import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  addPage,
  createProjectDoc,
  createPageSourceDoc,
  projectDoc,
  ImportId,
  Page,
} from "@virta/schema";
import {
  exportJobs,
  gitConnections,
  workspaceMembers,
  createDb,
  migrateDb,
  type Db,
  users,
  workspaces,
  projects,
  docs,
  docCheckpoints,
  projectVersions,
  projectVersionSources,
} from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { ObjectStorage, storageEnvShape } from "@virta/schema/storage";
import { eq } from "drizzle-orm";
import { unzipSync } from "fflate";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { composeExportJob, runExportJob } from "./export";
import { commit, folder, git, head, mockGithub, parent } from "./git-sync.fixture";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const url = new URL(process.env["DATABASE_URL"]!);
const admin = postgres(url.toString(), { max: 1 });
const name = "virta_test_" + randomUUID().replaceAll("-", "");
let db: Db;

beforeAll(async () => {
  await admin.unsafe(`CREATE DATABASE "${name}"`);
  url.pathname = "/" + name;
  db = createDb(url.toString());
  await migrateDb(db);
});
afterAll(async () => {
  await db.$client.end();
  await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.end();
});

async function capturedJob(tailwind = false) {
  const user = randomUUID(),
    workspace = randomUUID(),
    projectId = randomUUID();
  await db.insert(users).values({ id: user, email: user + "@example.com", name: "Editor" });
  await db.insert(workspaces).values({ id: workspace, name: "Studio", slug: workspace });
  await db.insert(projects).values({
    id: projectId,
    workspaceId: workspace,
    createdBy: user,
    slug: projectId,
    name: "Project",
  });
  const rootId = randomUUID(),
    sourceId = randomUUID();
  await db.insert(docs).values([
    { id: rootId, kind: "project", ownerId: projectId },
    { id: sourceId, kind: "page", parentDocId: rootId, ownerId: projectId },
  ]);
  const doc = createProjectDoc(
    {
      libraryPrefix: "shop",
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
    },
    "system",
  );
  addPage(
    projectDoc(doc),
    Page.parse({
      id: "000000000001",
      name: "Sale",
      kind: "screen",
      sourceDocId: sourceId,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      deterministic: false,
    }),
    "system",
  );
  if (tailwind)
    projectDoc(doc).imports.set(
      ImportId.parse("tailwindcss4"),
      {
        kind: "tailwind",
        version: "4.3.5",
        css: "@theme { --color-apple: green; }",
      },
      "system",
    );
  const source = createPageSourceDoc(
    { html: tailwind ? '<p class="bg-apple">Captured</p>' : "<p>Captured</p>" },
    "system",
  );
  const rootCp = randomUUID(),
    sourceCp = randomUUID(),
    versionId = randomUUID(),
    jobId = randomUUID();
  await db.insert(docCheckpoints).values([
    { id: rootCp, docId: rootId, state: Y.encodeStateAsUpdate(doc), uptoUpdateId: 0n },
    { id: sourceCp, docId: sourceId, state: Y.encodeStateAsUpdate(source), uptoUpdateId: 0n },
  ]);
  await db
    .insert(projectVersions)
    .values({ id: versionId, projectId, kind: "named", name: "Release", checkpointId: rootCp });
  await db
    .insert(projectVersionSources)
    .values({ versionId, docId: sourceId, checkpointId: sourceCp });
  await db
    .insert(exportJobs)
    .values({ id: jobId, projectId, versionId, profile: "static", target: "download" });
  source.getText("html").insert(0, '<div class="p-5">Later</div>');
  await db
    .insert(docCheckpoints)
    .values({ docId: sourceId, state: Y.encodeStateAsUpdate(source), uptoUpdateId: 1n });
  doc.destroy();
  source.destroy();
  return { projectId, jobId, versionId, rootId, sourceId, workspace, user };
}

it("composes only the job's captured project and source checkpoints", async () => {
  const { projectId, jobId, versionId } = await capturedJob();
  const { tree: files } = await composeExportJob(db, projectId, jobId);
  expect(JSON.parse(String(files.get("virta.json")))).toMatchObject({ version: versionId });
  expect(files.get("pages/sale.html")).toContain("<body><p>Captured</p></body>");
  await expect(composeExportJob(db, randomUUID(), jobId)).rejects.toMatchObject({
    code: "not_found",
  });
  const missing = randomUUID();
  await db
    .insert(exportJobs)
    .values({ id: missing, projectId, profile: "static", target: "download" });
  await expect(composeExportJob(db, projectId, missing)).rejects.toMatchObject({
    code: "conflict",
  });
});

it("ignores foreign, non-child and mismatched source checkpoints", async () => {
  const { projectId, versionId, rootId, sourceId, workspace, user } = await capturedJob();
  const other = randomUUID();
  await db.insert(projects).values({
    id: other,
    workspaceId: workspace,
    createdBy: user,
    slug: other,
    name: "Other",
  });
  const foreign = randomUUID(),
    detached = randomUUID(),
    sibling = randomUUID();
  await db.insert(docs).values([
    { id: foreign, kind: "page", ownerId: other, parentDocId: rootId },
    { id: detached, kind: "page", ownerId: projectId },
    { id: sibling, kind: "page", ownerId: projectId, parentDocId: rootId },
  ]);
  for (const docId of [foreign, detached, sibling]) {
    const checkpointId = randomUUID();
    await db.insert(docCheckpoints).values({
      id: checkpointId,
      docId,
      state: new Uint8Array([0, 0]),
      uptoUpdateId: 0n,
    });
    await db.insert(projectVersionSources).values({
      versionId,
      docId: docId === sibling ? randomUUID() : docId,
      checkpointId,
    });
  }
  const versions = new ProjectVersions(db, async () => {});
  const snapshot = await versions.loadProjectVersion(projectId, versionId);
  expect([...snapshot.sources.keys()]).toEqual([sourceId]);
});

it("compiles Tailwind using only the captured import and page classes", async () => {
  const { projectId, jobId } = await capturedJob(true);
  const { tree } = await composeExportJob(db, projectId, jobId);
  expect(tree.get("styles/tailwind.css")).toContain(".bg-apple");
  expect(tree.get("styles/tailwind.css")).not.toContain(".p-5");
});

const config = {
  origin: "http://localhost",
  signingKey: () => {
    throw new Error("Unexpected agent capture");
  },
};
it("stores the captured ZIP in S3, accessible with a temporary signature", async () => {
  const { jobId, projectId, versionId, workspace } = await capturedJob();
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const key = `exports/${workspace}/${projectId}/${jobId}.zip`;
  try {
    await runExportJob(db, storage, { jobId, projectId, options: { assetMode: "local" } }, config);
    const [job] = await db.select().from(exportJobs).where(eq(exportJobs.id, jobId));
    expect(job).toMatchObject({ status: "succeeded", resultRef: key, versionId });
    const response = await fetch(await storage.presignGet(key, 60));
    expect(response.ok).toBe(true);
    const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
    expect(Object.keys(files)).toEqual(
      expect.arrayContaining([
        "index.html",
        "pages/sale.html",
        "tokens/tokens.css",
        "flows.json",
        "virta.json",
      ]),
    );
    expect(new TextDecoder().decode(files["pages/sale.html"])).toContain("<p>Captured</p>");
    expect(JSON.parse(new TextDecoder().decode(files["virta.json"]))).toMatchObject({
      version: versionId,
    });
  } finally {
    await storage.delete(key);
    storage.close();
  }
});

it("keeps a safe failure log and ignores terminal job redelivery", async () => {
  const { projectId, jobId } = await capturedJob();
  const storage = {
    get: () => Promise.resolve(undefined),
    put: () => Promise.reject(new Error("private diagnostic")),
  };
  const payload = { projectId, jobId, options: { assetMode: "local" as const } };
  await expect(runExportJob(db, storage, payload, config)).rejects.toThrow("private diagnostic");
  await runExportJob(db, storage, payload, config);
  const [job] = await db.select().from(exportJobs).where(eq(exportJobs.id, jobId));
  expect(job).toMatchObject({
    status: "failed",
    resultRef: null,
    log: "queued\ncompose\nzip\nupload\nupload_failed",
  });
});

it.each(["direct", "external", "pr"])("publishes a pinned Git export in %s mode", async (mode) => {
  const { user, projectId, jobId, workspace } = await capturedJob();
  const owner = randomUUID(),
    connectionId = randomUUID();
  await db.insert(users).values({ id: owner, email: owner + "@example.com", name: "Owner" });
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: workspace, userId: user, role: "editor" });
  const target = { repo: "org/site", branch: "main", pathPrefix: "dist" };
  const previous = "f".repeat(40);
  await db.insert(gitConnections).values({
    ...target,
    id: connectionId,
    projectId,
    createdBy: owner,
    installationRef: "12",
    provider: "github",
    exportProfile: "static",
    lastSyncedSha: previous,
  });
  await db
    .update(exportJobs)
    .set({
      target: "git",
      gitSync: {
        ...target,
        connectionId,
        actorId: user,
        message: "Release",
        pullRequest: mode === "pr",
      },
    })
    .where(eq(exportJobs.id, jobId));
  const { calls, fetchFn } = mockGithub(mode === "direct" ? previous : head);
  vi.stubGlobal("fetch", fetchFn);
  try {
    const storage = {
      get: () => Promise.resolve(undefined),
      put: () => Promise.reject(new Error("Unexpected ZIP")),
    };
    const run = () =>
      runExportJob(
        db,
        storage,
        { jobId, projectId, options: { assetMode: "local" } },
        { ...config, git },
      );
    if (mode === "external") await expect(run()).rejects.toMatchObject({ code: "conflict" });
    else await run();
    const count = calls.length;
    await run();
    expect(calls).toHaveLength(count);
    const [job] = await db.select().from(exportJobs).where(eq(exportJobs.id, jobId));
    const [connection] = await db
      .select()
      .from(gitConnections)
      .where(eq(gitConnections.id, connectionId));
    expect(connection?.lastSyncedSha).toBe(mode === "direct" ? commit : previous);
    if (mode === "external") {
      expect(job?.status).toBe("failed");
      expect(job?.log).toMatch(/external_changes$/);
      expect(calls.some((c) => c.path.startsWith("/git/refs") || c.path === "/git/commits")).toBe(
        false,
      );
      return;
    }
    expect(job).toMatchObject({ status: "succeeded", gitSync: { sha: commit } });
    const trees = calls.filter((c) => c.path === "/git/trees");
    expect(trees).toHaveLength(2);
    const files = z
      .object({ tree: z.array(z.object({ path: z.string(), content: z.string().optional() })) })
      .parse(trees[0]?.body);
    expect(files.tree.find((file) => file.path === "pages/sale.html")?.content).toContain(
      "Captured",
    );
    expect(trees[1]?.body).toEqual({
      base_tree: parent,
      tree: [{ type: "tree", mode: "040000", path: "dist", sha: folder }],
    });
    expect(calls.find((c) => c.path === "/git/commits")?.body).toMatchObject({
      message: "Release",
      author: { name: "Editor", email: user + "@example.com" },
    });
    if (mode === "pr") {
      expect(calls.find((c) => c.path === "/git/refs")?.body).toMatchObject({
        sha: commit,
        ref: expect.stringMatching(/^refs\/heads\/virta\//) as unknown,
      });
      expect(calls.at(-1)).toMatchObject({
        path: "/pulls",
        body: { base: "main", title: "Release" },
      });
      expect(job?.gitSync?.number).toBe(42);
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    } else
      expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { force: false, sha: commit } });
  } finally {
    vi.unstubAllGlobals();
  }
});
