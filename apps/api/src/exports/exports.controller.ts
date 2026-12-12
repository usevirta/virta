import { randomUUID } from "node:crypto";
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  Param,
  Post,
  Query,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { can, migrateDoc, projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  docCheckpoints,
  exportJobs,
  loadDocState,
  projectVersions,
  type Db,
} from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { readBoards, readPageDatasets, readStartingPoints } from "@virta/schema/ops";
import { exportKey, exportRequest, QUEUE_NAMES, type ExportJobPayload } from "@virta/schema/queues";
import { Queue } from "bullmq";
import { and, eq } from "drizzle-orm";
import * as Y from "yjs";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { CurrentUser } from "../auth/current-user";
import { RateLimiter } from "../auth/rate-limiter";
import { DocFlushService } from "../collab/doc-flush.service";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { STORAGE } from "../storage/storage.module";
import type { ObjectStorage } from "@virta/schema/storage";
import type { Redis } from "ioredis";

const uuid = new ZodValidationPipe(z.uuid());
const versionWhere = (projectId: string, id: string) =>
  and(eq(projectVersions.projectId, projectId), eq(projectVersions.id, id));

@Controller("projects/:id/exports")
export class ExportsController implements OnApplicationShutdown {
  private queue?: Queue<ExportJobPayload>;
  private readonly logger = new Logger(ExportsController.name);
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(STORAGE) private readonly storage: ObjectStorage,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async onApplicationShutdown() {
    await this.queue?.close();
  }

  private async access(projectId: string, user: string, db: Pick<Db, "select"> = this.db) {
    const access = await this.projects.resolve(db, projectId, user);
    if (!can(access.role, "export")) throw new ForbiddenError("Export permission required");
    if (access.project.archivedAt) throw new NotFoundError();
    return access;
  }

  @Get("options")
  @Header("Cache-Control", "private, no-store")
  async options(
    @Param("id", uuid) projectId: string,
    @CurrentUser() user: string,
    @Query("versionId", new ZodValidationPipe(z.uuid().optional())) versionId?: string,
  ) {
    const { rootDocId } = await this.access(projectId, user);
    await this.limiter.hit({ key: "export-options:" + user, limit: 60, windowSeconds: 60 });
    const doc = new Y.Doc();
    try {
      if (versionId) {
        const [root] = await this.db
          .select({ state: docCheckpoints.state })
          .from(projectVersions)
          .innerJoin(docCheckpoints, eq(docCheckpoints.id, projectVersions.checkpointId))
          .where(and(versionWhere(projectId, versionId), eq(docCheckpoints.docId, rootDocId)));
        if (!root) throw new NotFoundError();
        Y.applyUpdate(doc, root.state);
      } else {
        await this.flush.flush(rootDocId);
        const state = await loadDocState(this.db, rootDocId);
        if (!state) throw new NotFoundError();
        applyStoredDoc(doc, state);
      }
      migrateDoc(doc);
      const project = projectDoc(doc);
      return {
        publicAssets: Boolean(this.config.EXPORT_PUBLIC_BASE_URL),
        pages: project.pages.ids().map((id) => ({
          id,
          name: project.pages.at(id)?.get("name"),
          kind: project.pages.at(id)?.get("kind"),
          datasets: readPageDatasets(project, id).map((d) => d.name),
        })),
        starts: readBoards(project).flatMap((board) =>
          readStartingPoints(project, board.id).map((start) => ({
            boardId: board.id,
            startId: start.id,
            name: board.name + " / " + start.name,
          })),
        ),
      };
    } finally {
      doc.destroy();
    }
  }

  @Post()
  @HttpCode(202)
  async create(
    @Param("id", uuid) projectId: string,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(exportRequest)) body: z.infer<typeof exportRequest>,
  ) {
    await this.access(projectId, user);
    await this.limiter.hit({ key: "export:" + user, limit: 6, windowSeconds: 60 });
    const { profile, options, target, versionId } = body;
    if (options.assetMode === "public" && !this.config.EXPORT_PUBLIC_BASE_URL)
      throw new ConflictError("Public assets unavailable");
    const id = randomUUID();
    const pin = async (cut: string, tx: Pick<Db, "select" | "insert">) => {
      const { project } = await this.access(projectId, user, tx);
      await tx
        .insert(exportJobs)
        .values({ id, projectId, profile, target, versionId: cut, log: "queued" });
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId: user,
          actorKind: "user",
          action: "export.create",
          target: id,
          meta: {
            projectId,
            versionId: cut,
            profile,
            target,
            assetMode: options.assetMode,
            includeComments: options.includeComments === true,
          },
        },
        tx,
      );
    };
    if (versionId) {
      await this.db.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: projectVersions.id })
          .from(projectVersions)
          .where(versionWhere(projectId, versionId))
          .for("key share");
        if (!row) throw new NotFoundError();
        await pin(row.id, tx);
      });
    } else {
      const snapshots = new ProjectVersions(this.db, (id) => this.flush.flush(id));
      await snapshots.captureProjectVersion(
        projectId,
        "auto",
        undefined,
        undefined,
        user,
        pin,
        false,
        pin,
      );
    }
    try {
      if (!this.queue) {
        this.queue = new Queue(QUEUE_NAMES.export, { connection: this.redis });
        this.queue.on("error", (error) => this.logger.error(error.message));
      }
      await this.queue.add(
        QUEUE_NAMES.export,
        { projectId, jobId: id, options },
        { jobId: id, removeOnComplete: true, removeOnFail: 100 },
      );
    } catch (error) {
      this.logger.error({ message: "Export dispatch failed", id, error });
      await this.db
        .update(exportJobs)
        .set({ status: "failed", log: "queued\ndispatch_failed" })
        .where(and(eq(exportJobs.id, id), eq(exportJobs.status, "queued")));
    }
    return { id };
  }

  @Get(":jobId")
  @Header("Cache-Control", "private, no-store")
  async status(
    @Param("id", uuid) projectId: string,
    @Param("jobId", uuid) id: string,
    @CurrentUser() user: string,
  ) {
    const { project } = await this.access(projectId, user);
    const [job] = await this.db
      .select()
      .from(exportJobs)
      .where(
        and(
          eq(exportJobs.projectId, projectId),
          eq(exportJobs.id, id),
          eq(exportJobs.target, "download"),
        ),
      );
    if (!job) throw new NotFoundError();
    const key = exportKey(project.workspaceId, projectId, id);
    const url =
      job.status === "succeeded" && job.resultRef === key
        ? await this.storage.presignGet(key, 300)
        : null;
    return { id, status: job.status, versionId: job.versionId, log: job.log, url };
  }
}
