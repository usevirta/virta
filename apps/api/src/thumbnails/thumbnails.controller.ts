import {
  Controller,
  Post,
  HttpCode,
  Get,
  Header,
  Inject,
  Param,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { BoardId, projectDoc, NodeId } from "@virta/schema";
import { loadDocState, applyStoredDoc, frameThumbnails, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import {
  thumbnailCoolingDown,
  QUEUE_NAMES,
  thumbnailJobOptions,
  type FrameThumbnailPayload,
} from "@virta/schema/queues";
import { Queue } from "bullmq";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { RateLimiter } from "../auth/rate-limiter";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { STORAGE } from "../storage/storage.module";
import type { ObjectStorage } from "@virta/schema/storage";
import type { Redis } from "ioredis";

@Controller("projects/:id")
export class ThumbnailsController implements OnApplicationShutdown {
  private queue?: Queue<FrameThumbnailPayload>;
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(STORAGE) private readonly storage: ObjectStorage,
  ) {}
  private jobs() {
    if (!this.queue) {
      this.queue = new Queue(QUEUE_NAMES.frameThumbnail, { connection: this.redis });
      this.queue.on("error", () => undefined);
    }
    return this.queue;
  }

  @Post("boards/:boardId/thumbnails")
  @HttpCode(202)
  async openBoard(
    @Param("id", new ZodValidationPipe(z.uuid())) projectId: string,
    @Param("boardId", new ZodValidationPipe(BoardId)) boardId: BoardId,
    @CurrentUser() userId: string,
  ) {
    const { rootDocId, project } = await this.projects.resolve(this.db, projectId, userId);
    if (project.archivedAt !== null) throw new NotFoundError();
    await this.limiter.hit({ key: "board-thumbnails:" + userId, limit: 30, windowSeconds: 60 });
    const stored = await loadDocState(this.db, rootDocId);
    if (!stored) return;
    const doc = new Y.Doc();
    try {
      applyStoredDoc(doc, stored);
      const nodes = projectDoc(doc).boards.at(boardId)?.record("nodes");
      if (!nodes) return;
      const rows = await this.db
        .select()
        .from(frameThumbnails)
        .where(eq(frameThumbnails.rootDocId, rootDocId));
      const cached = new Map(rows.map((row) => [row.frameId, row]));
      const jobs = nodes
        .ids()
        .filter((id) => {
          const row = cached.get(id);
          return (
            nodes.at(id)?.get("type") === "frame" && !row?.objectKey && !thumbnailCoolingDown(row)
          );
        })
        .map((frameId) => {
          const data = { rootDocId, frameId };
          return { name: QUEUE_NAMES.frameThumbnail, data, opts: thumbnailJobOptions(data) };
        });
      for (let i = 0; i < jobs.length; i += 100) await this.jobs().addBulk(jobs.slice(i, i + 100));
    } finally {
      doc.destroy();
    }
  }

  @Get("frames/:frameId/thumbnail")
  @Header("Cache-Control", "private, no-store")
  async get(
    @Param("id", new ZodValidationPipe(z.uuid())) projectId: string,
    @Param("frameId", new ZodValidationPipe(NodeId)) frameId: NodeId,
    @CurrentUser() userId: string,
  ) {
    const { rootDocId, project } = await this.projects.resolve(this.db, projectId, userId);
    if (project.archivedAt !== null) throw new NotFoundError();
    await this.limiter.hit({ key: "thumbnails:" + userId, limit: 600, windowSeconds: 60 });
    const [row] = await this.db
      .select()
      .from(frameThumbnails)
      .where(and(eq(frameThumbnails.rootDocId, rootDocId), eq(frameThumbnails.frameId, frameId)));
    if (!row) {
      // A cold miss must belong to this root before it can create work.
      const stored = await loadDocState(this.db, rootDocId);
      if (!stored) throw new NotFoundError();
      const doc = new Y.Doc();
      try {
        applyStoredDoc(doc, stored);
        const { boards } = projectDoc(doc);
        if (
          !boards
            .ids()
            .some((id) => boards.at(id)?.record("nodes")?.at(frameId)?.get("type") === "frame")
        )
          throw new NotFoundError();
      } finally {
        doc.destroy();
      }
    }
    const available = !!row?.objectKey && !!(await this.storage.head(row.objectKey));
    // Also repair missed invalidations and pick up library pins and asset processing changes.
    if (
      !thumbnailCoolingDown(row) &&
      (await this.redis.set(
        `thumb-check:${rootDocId}:${frameId}:${row?.failedAt ? "retry" : available ? "hit" : "miss"}`,
        "1",
        "EX",
        available && !row?.failedAt ? 900 : 15,
        "NX",
      ))
    ) {
      const payload = { rootDocId, frameId };
      await this.jobs().add(QUEUE_NAMES.frameThumbnail, payload, thumbnailJobOptions(payload));
    }
    return available && row?.objectKey
      ? { url: await this.storage.presignGet(row.objectKey, 300), revision: row.objectKey }
      : { url: null, revision: null };
  }
  async onApplicationShutdown() {
    await this.queue?.close();
  }
}
