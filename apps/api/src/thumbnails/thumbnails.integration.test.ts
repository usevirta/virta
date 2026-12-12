import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Test } from "@nestjs/testing";
import {
  createDb,
  migrateDb,
  projects,
  docs,
  docCheckpoints,
  frameThumbnails,
  users,
  workspaces,
  workspaceMembers,
} from "@virta/schema/db";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { QUEUE_NAMES, thumbnailJobOptions } from "@virta/schema/queues";
import { ObjectStorage, storageEnvShape } from "@virta/schema/storage";
import { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { z } from "zod";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { DomainExceptionFilter } from "../common/errors";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { STORAGE } from "../storage/storage.module";
import { ThumbnailsController } from "./thumbnails.controller";
import type { AuthenticatedRequest } from "../auth/current-user";
import type { INestApplication } from "@nestjs/common";

const root = resolve(import.meta.dirname, "../../../..");
process.loadEnvFile(resolve(root, existsSync(resolve(root, ".env")) ? ".env" : ".env.example"));

describe("project thumbnails", () => {
  const url = new URL(process.env["DATABASE_URL"]!);
  const admin = createDb(url.href);
  const name = "virta_test_" + randomUUID().replaceAll("-", "");
  url.pathname = "/" + name;
  const db = createDb(url.href);
  const redisUrl = new URL(process.env["REDIS_URL"]!);
  redisUrl.pathname = "/13";
  const redis = new Redis(redisUrl.href);
  const queue = new Queue(QUEUE_NAMES.frameThumbnail, { connection: redis });
  const storage = ObjectStorage.fromEnv(z.object(storageEnvShape).parse(process.env));
  const head = vi.spyOn(storage, "head");
  const workspaceId = randomUUID(),
    member = randomUUID(),
    stranger = randomUUID();
  const projectId = randomUUID(),
    other = randomUUID(),
    rootDocId = randomUUID(),
    sourceDocId = randomUUID();
  const node = frame("frame0000001");
  const payload = { rootDocId, frameId: node.id };
  const jobId = () => queue.getDeduplicationJobId(thumbnailJobOptions(payload).deduplication.id);
  let app: INestApplication;
  const request = async (user = member, id = projectId, board = false) =>
    fetch(
      (await app.getUrl()) +
        "/projects/" +
        id +
        (board ? "/boards/" + BOARD + "/thumbnails" : "/frames/" + node.id + "/thumbnail"),
      { method: board ? "POST" : "GET", headers: { "x-test-user": user } },
    );

  beforeAll(async () => {
    await admin.$client.query(`CREATE DATABASE "${name}"`);
    await migrateDb(db);
    await db
      .insert(users)
      .values([member, stranger].map((id) => ({ id, email: id + "@example.com", name: "Editor" })));
    await db.insert(workspaces).values({ id: workspaceId, name: "Studio", slug: workspaceId });
    await db.insert(workspaceMembers).values({ workspaceId, userId: member, role: "editor" });
    for (const id of [projectId, other]) {
      await db
        .insert(projects)
        .values({ id, workspaceId, createdBy: member, name: "Project", slug: id });
      const docId = id === projectId ? rootDocId : randomUUID();
      await db.insert(docs).values({ id: docId, kind: "project", ownerId: id });
      const project = projectWith(id === projectId ? [node] : []);
      await db.insert(docCheckpoints).values({
        docId,
        state: Buffer.from(Y.encodeStateAsUpdate(project.doc)),
        uptoUpdateId: 0n,
      });
      project.doc.destroy();
    }
    await db
      .insert(docs)
      .values({ id: sourceDocId, parentDocId: rootDocId, kind: "page", ownerId: projectId });
    await db
      .insert(frameThumbnails)
      .values({ ...payload, sourceDocId, objectKey: "thumbs/test.png" });
    head.mockResolvedValue({ size: 3, mime: "image/png", sha256: undefined });
    const moduleRef = await Test.createTestingModule({
      controllers: [ThumbnailsController],
      providers: [
        ProjectsService,
        AccessEventsService,
        AuditService,
        RateLimiter,
        { provide: DB, useValue: db },
        { provide: REDIS, useValue: redis },
        { provide: STORAGE, useValue: storage },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new DomainExceptionFilter());
    app.useGlobalGuards({
      canActivate(context) {
        const req = context
          .switchToHttp()
          .getRequest<AuthenticatedRequest & { headers: Record<string, string> }>();
        req.userId = req.headers["x-test-user"]!;
        return true;
      },
    });
    await app.listen(0, "127.0.0.1");
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
    const id = await jobId();
    if (id) await queue.remove(id);
    await queue.close();
    await redis.quit();
    storage.close();
    await db.$client.end();
    await admin.$client.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.$client.end();
  });
  it("refuses outsiders, unknown frame IDs in another project and archived projects", async () => {
    expect((await request(stranger)).status).toBe(403);
    expect((await request(member, other)).status).toBe(404);
    await db.update(projects).set({ archivedAt: new Date() }).where(eq(projects.id, other));
    expect((await request(member, other, true)).status).toBe(404);
    expect((await request(member, other)).status).toBe(404);
    expect(head).not.toHaveBeenCalled();
  });
  it("signs a fallback for five minutes and suppresses retries until backoff expires", async () => {
    const slot = eq(frameThumbnails.rootDocId, rootDocId);
    await db.update(frameThumbnails).set({ failedAt: new Date(), failureCount: 2 }).where(slot);
    const res = await request();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string };
    expect(new URL(body.url).searchParams.get("X-Amz-Expires")).toBe("300");
    await db
      .update(frameThumbnails)
      .set({ objectKey: null, failedAt: new Date(Date.now() - 35000) })
      .where(slot);
    expect(await (await request()).json()).toEqual({ url: null, revision: null });
    expect((await request(member, projectId, true)).status).toBe(202);
    expect(await jobId()).toBeNull();
    await db
      .update(frameThumbnails)
      .set({ failedAt: new Date(Date.now() - 65000) })
      .where(slot);
    expect((await request()).status).toBe(200);
    expect(await jobId()).toBeTruthy();
  });
});
