import { randomUUID } from "node:crypto";
import { Injectable, Inject, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { can } from "@virta/schema";
import { exportJobs, projectVersions, type Db } from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitedError,
} from "@virta/schema/errors";
import { QUEUE_NAMES, type ExportJobPayload, type exportRequest } from "@virta/schema/queues";
import { Queue } from "bullmq";
import { and, desc, eq, sql } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { DocFlushService } from "../collab/doc-flush.service";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import type { Redis } from "ioredis";
import type { z } from "zod";

type GitRequest = {
  target: "git";
  profile: z.infer<typeof exportRequest>["profile"];
  versionId: string | null;
  options: { assetMode: "local" };
  gitSync: NonNullable<typeof exportJobs.$inferInsert.gitSync>;
};

const pendingAutoSync = () =>
  and(
    eq(exportJobs.target, "git"),
    eq(exportJobs.status, "queued"),
    sql`(${exportJobs.gitSync}->>'dispatchAfter')::bigint <= ${Date.now()}`,
  );

@Injectable()
export class ExportService implements OnApplicationShutdown {
  private queue?: Queue<ExportJobPayload>;
  private readonly logger = new Logger(ExportService.name);
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async onApplicationShutdown() {
    await this.queue?.close();
  }

  async access(projectId: string, user: string, db: Pick<Db, "select"> = this.db) {
    const access = await this.projects.resolve(db, projectId, user);
    if (!can(access.role, "export")) throw new ForbiddenError("Export permission required");
    if (access.project.archivedAt) throw new NotFoundError();
    return access;
  }

  async enqueue(
    projectId: string,
    user: string,
    body: z.infer<typeof exportRequest> | GitRequest,
    actorKind: "agent" | "user" = "user",
  ) {
    await this.access(projectId, user);
    const automatic = body.target === "git" && body.gitSync.automatic;
    if (!automatic) await this.charge(user);
    const { profile, options, target, versionId } = body;
    if (options.assetMode === "public" && !this.config.EXPORT_PUBLIC_BASE_URL)
      throw new ConflictError("Public assets unavailable");
    const id = randomUUID();
    const pin = async (cut: string, tx: Pick<Db, "select" | "insert">) => {
      const { project, role } = await this.access(projectId, user, tx);
      if (body.target === "git" && !can(role, "connectGitAndTokens")) throw new ForbiddenError();
      await tx.insert(exportJobs).values({
        id,
        projectId,
        profile,
        target,
        versionId: cut,
        gitSync:
          body.target === "git"
            ? {
                ...body.gitSync,
                ...(automatic ? { dispatchAfter: Date.now() } : {}),
              }
            : null,
        log: "queued",
      });
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId: user,
          actorKind,
          action: target === "git" ? "git.sync" : "export.create",
          target: id,
          meta: {
            projectId,
            versionId: cut,
            profile,
            target,
            assetMode: options.assetMode,
            includeComments: target === "download" && options.includeComments === true,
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
          .where(and(eq(projectVersions.projectId, projectId), eq(projectVersions.id, versionId)))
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
    if (automatic) {
      await this.dispatchAutoSync(id);
      return { id };
    }
    try {
      await this.dispatch({
        projectId,
        jobId: id,
        options:
          actorKind === "agent" && target === "download"
            ? {
                staticLinks: profile === "static",
                ...options,
                firstDatasets: options.datasets === undefined,
              }
            : options,
      });
    } catch (error) {
      this.logger.error({ message: "Export dispatch failed", id, error });
      await this.db
        .update(exportJobs)
        .set({ status: "failed", log: "queued\ndispatch_failed" })
        .where(and(eq(exportJobs.id, id), eq(exportJobs.status, "queued")));
    }
    return { id };
  }

  private charge(user: string) {
    return this.limiter.hit({ key: "export:" + user, limit: 6, windowSeconds: 60 });
  }

  protected async dispatch({ projectId, jobId: id, options }: ExportJobPayload) {
    if (!this.queue) {
      this.queue = new Queue(QUEUE_NAMES.export, { connection: this.redis });
      this.queue.on("error", (error) => this.logger.error(error.message));
    }
    await this.queue.add(
      QUEUE_NAMES.export,
      { projectId, jobId: id, options },
      { jobId: id, removeOnComplete: true, removeOnFail: 100 },
    );
  }

  async retryAutoSyncs() {
    const due = await this.db
      .select({ id: exportJobs.id })
      .from(exportJobs)
      .where(pendingAutoSync())
      .orderBy(exportJobs.createdAt)
      .limit(100);
    for (const { id } of due) await this.dispatchAutoSync(id);
  }

  private async dispatchAutoSync(id: string) {
    // The pinned row doubles as the durable dispatch request. Competing API
    // instances skip a claimed row, and BullMQ deduplicates by its stable ID.
    await this.db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(exportJobs)
        .where(and(eq(exportJobs.id, id), pendingAutoSync()))
        .for("update", { skipLocked: true });
      if (!job?.gitSync?.automatic) return;
      const sync = job.gitSync;
      // A newer named version may already have dispatched while this one waited.
      const [latest] = await tx
        .select({ id: exportJobs.id })
        .from(exportJobs)
        .innerJoin(projectVersions, eq(projectVersions.id, exportJobs.versionId))
        .where(
          and(
            eq(exportJobs.projectId, job.projectId),
            sql`${exportJobs.gitSync} @> ${JSON.stringify({ automatic: true, connectionId: sync.connectionId })}::jsonb`,
          ),
        )
        .orderBy(desc(projectVersions.createdAt), desc(exportJobs.id))
        .limit(1);
      if (latest?.id !== id) {
        await tx
          .update(exportJobs)
          .set({ status: "failed", log: "queued\nsuperseded" })
          .where(eq(exportJobs.id, id));
        return;
      }
      try {
        await this.charge(sync.actorId);
      } catch (error) {
        if (!(error instanceof RateLimitedError)) throw error;
        await tx
          .update(exportJobs)
          .set({
            gitSync: { ...sync, dispatchAfter: Date.now() + error.retryAfterSeconds * 1000 },
          })
          .where(eq(exportJobs.id, id));
        return;
      }
      await this.dispatch({ projectId: job.projectId, jobId: id, options: { assetMode: "local" } });
      await tx
        .update(exportJobs)
        .set({ gitSync: sql`${exportJobs.gitSync} - 'dispatchAfter'` })
        .where(eq(exportJobs.id, id));
    });
  }
}
