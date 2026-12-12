import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { can } from "@virta/schema";
import { docs, users, type Db } from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { LockRegistry, startLockSweeper, type LockRedis } from "@virta/schema/lock-registry";
import { and, eq, inArray } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import type { LockGrant, LockHolder } from "@virta/schema/locks";

/**
 * Project-scoped lock operations for browser users. Authorization lives here; atomicity, owner
 * checks and event publication live in the shared `LockRegistry`. Also runs the expiry sweeper
 * so `expired` events are emitted even when no other service does.
 */
@Injectable()
export class LockService implements OnModuleInit, OnModuleDestroy {
  private readonly registry: LockRegistry;
  private stopSweeper: (() => void) | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) redis: LockRedis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {
    this.registry = new LockRegistry(redis, { ttlSeconds: config.LOCK_TTL_SECONDS });
  }

  onModuleInit(): void {
    const logger = new Logger("LockSweeper");
    this.stopSweeper = startLockSweeper(this.registry, this.config.LOCK_SWEEP_INTERVAL_MS, (err) =>
      logger.warn(err instanceof Error ? err.message : String(err)),
    );
  }

  onModuleDestroy(): void {
    this.stopSweeper?.();
  }

  /** Takes (or renews) the lock on a page or component source document of the project. */
  async acquire(projectId: string, objectId: string, userId: string): Promise<LockGrant> {
    const { role } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "editProject")) throw new ForbiddenError("Edit rights on the project required");
    const [doc] = await this.db
      .select({ id: docs.id })
      .from(docs)
      .where(
        and(
          eq(docs.id, objectId),
          eq(docs.ownerId, projectId),
          inArray(docs.kind, ["page", "component"]),
        ),
      );
    if (!doc) throw new NotFoundError("Lockable document not found in this project");
    const [user] = await this.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new NotFoundError("User not found");
    return this.registry.acquire(projectId, objectId, {
      actorId: userId,
      actorKind: "user",
      actorName: user.name,
    });
  }

  async heartbeat(
    projectId: string,
    objectId: string,
    userId: string,
    token: string,
  ): Promise<LockHolder> {
    const { role } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "editProject")) throw new ForbiddenError("Edit rights on the project required");
    return this.registry.heartbeat(projectId, objectId, userId, token);
  }

  /** Any project member can release a lock they hold, even after losing edit rights. */
  async release(
    projectId: string,
    objectId: string,
    userId: string,
    token: string,
  ): Promise<boolean> {
    await this.projects.resolve(this.db, projectId, userId);
    return this.registry.release(projectId, objectId, userId, token);
  }

  /** Workspace admins only (10 · Multiplayer: "gli admin possono forzare il rilascio"). */
  async forceRelease(
    projectId: string,
    objectId: string,
    userId: string,
    actorKind: "agent" | "user" = "user",
  ): Promise<LockHolder | null> {
    const { project, role } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "manageMembers")) throw new ForbiddenError("Admin role required");
    const previous = await this.registry.forceRelease(projectId, objectId, userId);
    if (previous !== null) {
      await this.audit.record({
        workspaceId: project.workspaceId,
        actorId: userId,
        actorKind,
        action: "lock.force_release",
        target: objectId,
        meta: { projectId, holder: previous },
      });
    }
    return previous;
  }

  async get(projectId: string, objectId: string, userId: string): Promise<LockHolder | null> {
    await this.projects.resolve(this.db, projectId, userId);
    return this.registry.get(projectId, objectId);
  }

  /** Holders of every live lock of the project, for clients that watch many pages. */
  async list(
    projectId: string,
    userId: string,
  ): Promise<{ objectId: string; holder: LockHolder }[]> {
    await this.projects.resolve(this.db, projectId, userId);
    return this.registry.listByProject(projectId);
  }
}
