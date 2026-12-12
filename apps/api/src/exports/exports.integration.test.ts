import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import {
  auditLog,
  createDb,
  docCheckpoints,
  docs,
  exportJobs,
  gitConnections,
  migrateDb,
  projectGuests,
  projects,
  users,
  workspaceMembers,
  workspaces,
} from "@virta/schema/db";
import { projectWith } from "@virta/schema/ops/test-utils";
import { exportRequest, QUEUE_NAMES } from "@virta/schema/queues";
import { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it } from "vitest";
import * as Y from "yjs";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { SyncController, SyncRequest } from "../git/sync.controller";
import { ProjectsService } from "../projects/projects.service";
import { ExportService } from "./export.service";
import { ExportsController } from "./exports.controller";
import type { AccessEventsService } from "../access/access-events.service";
import type { DocFlushService } from "../collab/doc-flush.service";
import type { Config } from "../config/config";
import type { ObjectStorage } from "@virta/schema/storage";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));
const url = new URL(process.env["DATABASE_URL"]!);
const admin = createDb(url.href);
const name = "virta_test_" + randomUUID().replaceAll("-", "");
url.pathname = "/" + name;
const db = createDb(url.href);
const redisUrl = new URL(process.env["REDIS_URL"]!);
redisUrl.pathname = "/13";
const redis = new Redis(redisUrl.href);
const queue = new Queue(QUEUE_NAMES.export, { connection: redis });
const audit = new AuditService(db);
const flush = { flush: () => Promise.resolve() } as unknown as DocFlushService;
const service = new ExportService(
  db,
  new ProjectsService(db, audit, {} as AccessEventsService),
  redis,
  new RateLimiter(redis),
  audit,
  flush,
  {} as Config,
);
const controller = new ExportsController(
  db,
  service,
  new RateLimiter(redis),
  {} as ObjectStorage,
  flush,
  {} as Config,
);
const member = randomUUID(),
  guest = randomUUID(),
  workspaceId = randomUUID(),
  projectId = randomUUID(),
  docId = randomUUID();
const jobs: string[] = [];
beforeAll(async () => {
  await admin.$client.query(`CREATE DATABASE "${name}"`);
  await migrateDb(db);
  await db
    .insert(users)
    .values([member, guest].map((id) => ({ id, email: id + "@example.com", name: "User" })));
  await db.insert(workspaces).values({ id: workspaceId, name: "Studio", slug: workspaceId });
  await db.insert(workspaceMembers).values({ workspaceId, userId: member, role: "viewer" });
  await db
    .insert(projects)
    .values({ id: projectId, workspaceId, createdBy: member, name: "Project", slug: projectId });
  await db
    .insert(projectGuests)
    .values({ projectId, userId: guest, invitedBy: member, permission: "comment" });
  await db.insert(docs).values({ id: docId, kind: "project", ownerId: projectId });
  const project = projectWith([]);
  await db
    .insert(docCheckpoints)
    .values({ docId, state: Y.encodeStateAsUpdate(project.doc), uptoUpdateId: 0n });
  project.doc.destroy();
});
afterAll(async () => {
  await service.onApplicationShutdown();
  for (const id of jobs) await queue.remove(id);
  await queue.close();
  await redis.quit();
  await db.$client.end();
  await admin.$client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.$client.end();
});
const body = exportRequest.parse({
  profile: "agent",
  target: "download",
  options: { includeComments: true },
});
it("forbids comment guests", async () => {
  await expect(controller.create(projectId, guest, body)).rejects.toMatchObject({
    code: "forbidden",
  });
});
it("pins the same unchanged draft, audits and enqueues each download for a viewer", async () => {
  const cuts = new Set<string>();
  for (let i = 0; i < 2; i++) {
    const { id } = await controller.create(projectId, member, body);
    jobs.push(id);
    const [row] = await db.select().from(exportJobs).where(eq(exportJobs.id, id));
    expect(row).toMatchObject({
      projectId,
      profile: "agent",
      status: "queued",
    });
    expect(row?.versionId).toBeTypeOf("string");
    cuts.add(row!.versionId!);
    expect((await queue.getJob(id))?.data).toEqual({ projectId, jobId: id, options: body.options });
    const [event] = await db.select().from(auditLog).where(eq(auditLog.target, id));
    expect(event).toMatchObject({ workspaceId, actorId: member, action: "export.create" });
  }
  expect(cuts.size).toBe(1);
});

it("audits Git dispatch and exposes a folder conflict only to editors of the connected project", async () => {
  const editor = randomUUID();
  await db.insert(users).values({ id: editor, email: editor + "@example.com", name: "Editor" });
  await db.insert(workspaceMembers).values({ workspaceId, userId: editor, role: "editor" });
  await db.insert(gitConnections).values({
    projectId,
    provider: "github",
    installationRef: "12",
    repo: "org/site",
    branch: "main",
    pathPrefix: "dist",
    exportProfile: "static",
    createdBy: editor,
  });
  const sync = new SyncController(db, service, new RateLimiter(redis));
  const input = SyncRequest.parse({ message: "Release" });
  await expect(sync.create(projectId, member, input)).rejects.toMatchObject({ code: "forbidden" });
  const { id } = await sync.create(projectId, editor, input);
  jobs.push(id);
  expect((await queue.getJob(id))?.data).toEqual({
    projectId,
    jobId: id,
    options: { assetMode: "local" },
  });
  const [event] = await db.select().from(auditLog).where(eq(auditLog.target, id));
  expect(event).toMatchObject({ action: "git.sync", actorId: editor, workspaceId });
  await db
    .update(exportJobs)
    .set({ status: "failed", log: "queued\ncompose\ngit\nexternal_changes" })
    .where(eq(exportJobs.id, id));
  await expect(sync.history(projectId, member)).rejects.toMatchObject({ code: "forbidden" });
  expect(await sync.history(projectId, editor)).toMatchObject({
    author: "Editor",
    history: [{ id, author: "Editor", message: "Release", proposePullRequest: true }],
  });
  await db
    .update(gitConnections)
    .set({ pathPrefix: "other" })
    .where(eq(gitConnections.projectId, projectId));
  expect((await sync.history(projectId, editor)).history).toEqual([]);
});
