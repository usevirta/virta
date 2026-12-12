import { randomUUID } from "node:crypto";
import {
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from "@nestjs/common";
import { auditLog, docs, projects, type Db } from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { appendRestore } from "@virta/schema/db/restore";
import {
  executeRestore,
  restoreKeys,
  RestoreReply,
  RESULT_TTL,
  type RestoreJob,
} from "@virta/schema/db/restore-request";
import { ConflictError, ForbiddenError, LockedError, NotFoundError } from "@virta/schema/errors";
import { LockRegistry } from "@virta/schema/lock-registry";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { RateLimiter } from "../auth/rate-limiter";
import { DocFlushService } from "../collab/doc-flush.service";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { uuid } from "./versions.controller";
import { VersionsService } from "./versions.service";
import type { Redis } from "ioredis";

@Controller("projects/:id/versions/:version/restore")
export class RestoreController {
  private readonly logger = new Logger(RestoreController.name);
  constructor(
    @Inject(VersionsService) private readonly versions: VersionsService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DB) private readonly db: Db,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
  ) {}
  @Post()
  @HttpCode(202)
  async restore(
    @Param("id", uuid) projectId: string,
    @Param("version", uuid) versionId: string,
    @CurrentUser() userId: string,
    @Query("requestId", new ZodValidationPipe(z.uuid().optional()))
    requestId: string = randomUUID(),
  ) {
    await this.versions.editable(projectId, userId);
    const job = { projectId, versionId, userId, requestId };
    const key = restoreKeys(this.config.REDIS_KEY_PREFIX).reply(job);
    if (await this.redis.exists(key)) return { requestId };
    await this.limiter.hit({
      key: "version-restore:" + userId + ":" + projectId,
      limit: 5,
      windowSeconds: 60,
    });
    if (await this.redis.set(key, "queued", "EX", 30, "NX")) {
      void this.dispatch(job)
        .catch(async (error: unknown) => {
          this.logger.error(error);
          // A publish may have reached a worker even if its acknowledgement was lost.
          await this.redis.eval(
            "if redis.call('get',KEYS[1]) == 'queued' then redis.call('set',KEYS[1],ARGV[1],'EX',ARGV[2]) end",
            1,
            key,
            JSON.stringify({ status: "failed" }),
            String(RESULT_TTL),
          );
        })
        .catch((error: unknown) => this.logger.error(error));
    }
    return { requestId };
  }
  private async dispatch(job: RestoreJob) {
    const prefix = this.config.REDIS_KEY_PREFIX,
      keys = restoreKeys(prefix);
    const owned = await this.db
      .select({ id: docs.id, kind: docs.kind })
      .from(docs)
      .where(eq(docs.ownerId, job.projectId));
    // Prefer a root holder, then any live source holder. Capture flushes all of them.
    for (const doc of owned.sort(
      (a, b) => Number(b.kind === "project") - Number(a.kind === "project"),
    )) {
      const holders = await this.flush.holders(doc.id);
      for (const instance of holders) {
        if (await this.redis.publish(keys.worker(instance), JSON.stringify(job))) return;
      }
      if (holders.size) throw new ServiceUnavailableException("Restore worker unavailable");
    }
    await executeRestore(
      this.redis,
      prefix,
      job,
      (checkLease) =>
        appendRestore(
          {
            db: this.db,
            versions: new ProjectVersions(this.db, (id) => this.flush.flush(id)),
            locks: new LockRegistry(this.redis),
            authorize: (tx) => this.versions.editable(job.projectId, job.userId, tx),
            checkLease,
          },
          job,
        ),
      (error) => this.logger.error(error),
    );
  }

  @Get(":requestId")
  @Header("Cache-Control", "private, no-store")
  async status(
    @Param("id", uuid) projectId: string,
    @Param("version", uuid) versionId: string,
    @CurrentUser() userId: string,
    @Param("requestId", uuid) requestId: string,
  ) {
    const workspaceId = await this.versions.editable(projectId, userId);
    const job = { projectId, userId, versionId, requestId };
    const keys = restoreKeys(this.config.REDIS_KEY_PREFIX),
      key = keys.reply(job);
    const [raw, owner] = await this.redis.mget(key, keys.lock(projectId));
    if (raw === "queued" || (raw === "pending" && owner === key)) return { status: "pending" };
    if (!raw) throw new NotFoundError("Unknown restore request");
    // A worker can exit between COMMIT and publishing its result. Wait out any transaction
    // holding the project row, then recover the outcome from its atomic audit record.
    let reply: RestoreReply;
    if (raw === "pending") {
      const audit = await this.db.transaction(async (tx) => {
        await tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, projectId))
          .for("no key update");
        return tx
          .select({ meta: auditLog.meta })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.workspaceId, workspaceId),
              eq(auditLog.actorId, userId),
              eq(auditLog.action, "version.restore"),
              eq(auditLog.target, versionId),
              sql`${auditLog.meta}->>'requestId' = ${requestId}`,
              sql`${auditLog.meta}->>'projectId' = ${projectId}`,
            ),
          )
          .limit(1);
      });
      const safetyId = audit[0]?.meta["safetyId"];
      reply = typeof safetyId === "string" ? { status: "ok", safetyId } : { status: "failed" };
      await this.redis.set(key, JSON.stringify(reply), "EX", RESULT_TTL);
    } else reply = RestoreReply.parse(JSON.parse(raw));
    switch (reply.status) {
      case "ok":
        return reply;
      case "locked":
        throw new LockedError(reply.holder, reply.since);
      case "not_found":
        throw new NotFoundError("Version not found");
      case "forbidden":
        throw new ForbiddenError();
      case "conflict":
        throw new ConflictError("Project changed during restore");
      case "failed":
        return { status: "failed" };
    }
  }
}
