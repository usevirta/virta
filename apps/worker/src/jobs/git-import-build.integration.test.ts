import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { createProjectDoc, CURRENT_SCHEMA_VERSION, newId, projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  assets,
  createDb,
  docCheckpoints,
  docs,
  gitImports,
  loadDocState,
  migrateDb,
  projects,
  users,
  workspaceMembers,
  workspaces,
} from "@virta/schema/db";
import { pinnedImports } from "@virta/schema/ops";
import { ObjectStorage, storageEnvShape } from "@virta/schema/storage";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { buildGitImport } from "./git-import-build";
import { isolatedDocker, readCommit } from "./git-runner";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));

it("stores the fixture entry as a pinned project ESM and reuses it on rebuild", async () => {
  const url = new URL(process.env["DATABASE_URL"]!);
  const admin = postgres(url.href, { max: 1 });
  const name = "virta_test_" + randomUUID().replaceAll("-", "");
  await admin.unsafe('CREATE DATABASE "' + name + '"');
  url.pathname = "/" + name;
  const db = createDb(url.href);
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const cwd = mkdtempSync(join(tmpdir(), "git-fixture-"));
  const git = (args: string[]) => execFileSync("git", args, { cwd });
  try {
    const code = "export const version = 1;";
    git(["init", "-q", "-b", "main"]);
    writeFileSync(join(cwd, "entry.js"), code);
    git(["add", "entry.js"]);
    git([
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.org",
      "commit",
      "-qm",
      "fixture",
    ]);
    git(["fetch", "-q", ".", "main"]);
    await migrateDb(db);
    const actorId = randomUUID(),
      workspaceId = randomUUID(),
      projectId = randomUUID(),
      docId = randomUUID(),
      id = randomUUID(),
      runId = randomUUID();
    await db.insert(users).values({ id: actorId, email: "a@example.org", name: "Ada" });
    await db.insert(workspaces).values({ id: workspaceId, name: "Studio", slug: "studio" });
    await db.insert(workspaceMembers).values({ workspaceId, userId: actorId, role: "editor" });
    await db
      .insert(projects)
      .values({ id: projectId, workspaceId, createdBy: actorId, name: "Project", slug: "project" });
    await db.insert(docs).values({
      id: docId,
      kind: "project",
      ownerId: projectId,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    });
    const doc = createProjectDoc(
      {
        libraryPrefix: "app",
        settings: {
          breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
          defaultBreakpointId: "desktop",
          visualEditor: { writeTailwind: false },
        },
      },
      "system",
    );
    await db
      .insert(docCheckpoints)
      .values({ docId, state: Y.encodeStateAsUpdate(doc), uptoUpdateId: 0n });
    const source = {
      kind: "git",
      repo: "https://github.com/example/ui",
      ref: "main",
      entry: "entry.js",
      build: "none",
    };
    await db.insert(gitImports).values({
      id,
      projectId,
      createdBy: actorId,
      source,
      runId,
      importId: newId(),
      esmId: newId(),
      cssId: newId(),
    });
    const build = (runId: string) =>
      buildGitImport(db, storage, { id, runId, actorId }, {}, (input, _token, cached, runner) =>
        readCommit((args) => Promise.resolve(git(args)), input, cached, runner),
      );
    await build(runId);
    const next = randomUUID();
    await db.update(gitImports).set({ runId: next, status: "queued" }).where(eq(gitImports.id, id));
    await build(next);
    const rows = await db.select().from(assets);
    expect(rows).toHaveLength(1);
    const item = rows[0]!;
    expect(item.kind).toBe("script");
    const bytes = await storage.get(item.storageKey);
    if (!bytes) throw new Error("Missing ESM");
    expect(await text(bytes)).toBe(code);
    const live = new Y.Doc();
    applyStoredDoc(live, (await loadDocState(db, docId))!);
    expect(pinnedImports(projectDoc(live))).toMatchObject([
      { assetId: item.id, kind: "esm", sha256: item.sha256 },
    ]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    for (const row of await db.select().from(assets)) await storage.delete(row.storageKey);
    storage.close();
    await db.$client.end();
    await admin.unsafe('DROP DATABASE "' + name + '" WITH (FORCE)');
    await admin.end();
  }
}, 60000);

it("the actual Vite sandbox cannot route to the host database, Redis or API", async () => {
  const output = await isolatedDocker([
    "node",
    "--input-type=module",
    "-e",
    `
    import net from "node:net";
    for (const port of [5432,6379,3101]) {
      await new Promise((resolve,reject)=>{
        const socket=net.connect(port,"172.17.0.1");
        socket.once("connect",()=>reject(new Error("Unexpected route")));
        socket.once("error",err=>err.code==="ENETUNREACH"?resolve():reject(err));
      });
    }
    process.stdout.write("isolated");
  `,
  ]);
  expect(output.toString()).toBe("isolated");
}, 30000);
