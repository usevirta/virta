import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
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
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { thinVersions } from "./thin-versions";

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

it("keeps each project's last old automatic version per UTC day and every named version", async () => {
  const user = randomUUID(),
    workspace = randomUUID();
  await db.insert(users).values({ id: user, email: user + "@example.com", name: "Editor" });
  await db.insert(workspaces).values({ id: workspace, name: "Studio", slug: workspace });
  const now = new Date("2026-03-01T12:00:00Z");
  const survivors = new Set<string>();
  for (let n = 0; n < 2; n++) {
    const project = randomUUID(),
      rootId = randomUUID(),
      source = randomUUID();
    await db.insert(projects).values({
      id: project,
      workspaceId: workspace,
      createdBy: user,
      slug: project,
      name: "Project",
    });
    await db.insert(docs).values([
      { id: rootId, kind: "project", ownerId: project },
      { id: source, kind: "page", parentDocId: rootId, ownerId: project },
    ]);
    const [rootCp, sourceCp] = await db
      .insert(docCheckpoints)
      .values(
        [rootId, source].map((docId) => ({
          docId,
          state: new Uint8Array([0, 0]),
          uptoUpdateId: 0n,
        })),
      )
      .returning();
    const versions = [];
    for (let day = 1; day <= 40; day++) {
      for (const [hour, kind] of [
        [6, "auto"],
        [12, "auto"],
        [18, "named"],
      ] as const) {
        const id = randomUUID(),
          createdAt = new Date(now.getTime() - day * 86_400_000);
        createdAt.setUTCHours(hour);
        versions.push({ id, projectId: project, kind, createdAt, checkpointId: rootCp!.id });
        if (kind === "named" || hour === 12 || day <= 30) survivors.add(id);
      }
    }
    await db.insert(projectVersions).values(versions);
    await db
      .insert(projectVersionSources)
      .values(
        versions.map((v) => ({ versionId: v.id, docId: source, checkpointId: sourceCp!.id })),
      );
  }
  expect(await thinVersions(db, now)).toBe(20);
  expect(await thinVersions(db, now)).toBe(0);
  expect(new Set((await db.select().from(projectVersions)).map((v) => v.id))).toEqual(survivors);
  expect(new Set((await db.select().from(projectVersionSources)).map((v) => v.versionId))).toEqual(
    survivors,
  );
  expect(await db.select().from(docCheckpoints)).toHaveLength(4);
});
