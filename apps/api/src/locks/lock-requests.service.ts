import { Inject, Injectable, Logger } from "@nestjs/common";
import { can } from "@virta/schema";
import { users, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, LockedError, NotFoundError } from "@virta/schema/errors";
import { LockRegistry } from "@virta/schema/lock-registry";
import {
  LOCK_FORCE_RELEASED,
  LOCK_REQUEST,
  LOCK_REQUEST_TTL_SECONDS,
  LOCK_REQUEST_ACCEPTED,
  LOCK_REQUEST_DECLINED,
  type LockAnswerPayload,
  type LockForceReleasedPayload,
  type LockRequestPayload,
  type LockRequestResolution,
} from "@virta/schema/notifications";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { NotificationsService } from "../notifications/notifications.service";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import type { LockHolder } from "@virta/schema/locks";
import type { Redis } from "ioredis";

/**
 * Stores a request unless one sent to the same holder is pending (then nothing changes). A request
 * left for an earlier holder is replaced. Returns `{created, previous}` as `[0|1, raw?]`.
 */
const PUT_REQUEST = `
local current = redis.call('GET', KEYS[1])
if current then
  local ok, stored = pcall(cjson.decode, current)
  if ok and type(stored) == 'table' and stored.holderId == ARGV[2] then return {0} end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
if current then return {1, current} end
return {1}
`;

/**
 * Compare-and-swap on a request: replaces it (keeping the TTL), or deletes it when the new value is
 * empty, only if it is still exactly the value that was read. Answers and withdrawals race through
 * this, so exactly one of them wins.
 */
const SWAP_REQUEST = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == '' then redis.call('DEL', KEYS[1]) else redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL') end
return 1
`;

const PutResult = z.tuple([z.number(), z.string().optional()]);

const StoredRequest = z.object({
  holderId: z.string(),
  notificationId: z.uuid().nullable(),
  pageName: z.string().nullable(),
});
type StoredRequest = z.infer<typeof StoredRequest>;

export type LockRequestInput = { message?: string | undefined; pageName?: string | undefined };

type Pending = { raw: string; request: StoredRequest };

/**
 * "Request control" on a locked page (10 · Multiplayer): the requester asks, the holder gets a
 * notification and answers. Accepting hands the lock over atomically; declining notifies the
 * requester. One pending request per requester and page, kept in Redis until it is answered,
 * withdrawn or expires. A request is bound to the holder it was sent to: once the lock moves it can
 * no longer be answered, and asking again reaches the new holder. Only that holder may answer, and
 * only editors may ask or receive.
 */
@Injectable()
export class LockRequestsService {
  private readonly logger = new Logger(LockRequestsService.name);
  private readonly registry: LockRegistry;
  private readonly prefix: string;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) config: Config,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
  ) {
    this.registry = new LockRegistry(redis, { ttlSeconds: config.LOCK_TTL_SECONDS });
    this.prefix = config.REDIS_KEY_PREFIX;
  }

  private key(projectId: string, objectId: string, requesterId: string): string {
    return `${this.prefix}lock-request:${projectId}:${objectId}:${requesterId}`;
  }

  /** Asks the holder for control. Idempotent while a request to this holder is pending. */
  async request(
    projectId: string,
    objectId: string,
    userId: string,
    input: LockRequestInput,
  ): Promise<{ holder: LockHolder }> {
    const { project, role } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "editProject")) throw new ForbiddenError("Edit rights on the project required");
    const holder = await this.registry.get(projectId, objectId);
    if (holder === null) throw new ConflictError("The lock is free: acquire it instead");
    if (holder.actorId === userId) throw new ConflictError("You already hold this lock");

    const key = this.key(projectId, objectId, userId);
    const pageName = input.pageName?.trim() || null;
    const pending: StoredRequest = { holderId: holder.actorId, notificationId: null, pageName };
    const raw = JSON.stringify(pending);
    const [created, previous] = PutResult.parse(
      await this.redis.eval(
        PUT_REQUEST,
        1,
        key,
        raw,
        holder.actorId,
        String(LOCK_REQUEST_TTL_SECONDS),
      ),
    );
    if (created === 0) return { holder };
    // A request left for an earlier holder: their item no longer offers to answer it.
    if (previous !== undefined) await this.settleQuietly(this.parse(previous), "cancelled");
    // Agents hold locks through MCP and release at their next safe point: nobody to notify.
    if (holder.actorKind !== "user") return { holder };

    const payload: LockRequestPayload = {
      projectId,
      objectId,
      projectName: project.name,
      pageName,
      requesterId: userId,
      requesterName: await this.userName(userId),
      message: input.message?.trim() || null,
    };
    let notificationId: string;
    try {
      notificationId = (await this.notifications.notify(holder.actorId, LOCK_REQUEST, payload)).id;
    } catch (error) {
      // Nobody was told: drop the request so asking again notifies.
      await this.swap(key, raw, "");
      throw error;
    }
    await this.swap(key, raw, JSON.stringify({ ...pending, notificationId }));
    return { holder };
  }

  /** The requester withdraws a pending request; the holder's notification shows it as cancelled. */
  async cancel(projectId: string, objectId: string, userId: string): Promise<boolean> {
    await this.projects.resolve(this.db, projectId, userId);
    const pending = await this.take(projectId, objectId, userId);
    if (pending === null) return false;
    await this.settleQuietly(pending, "cancelled");
    return true;
  }

  /** The holder hands the lock to the requester, who then acquires it to get the token. */
  async accept(
    projectId: string,
    objectId: string,
    requesterId: string,
    userId: string,
  ): Promise<{ holder: LockHolder }> {
    const { project } = await this.projects.resolve(this.db, projectId, userId);
    const pending = await this.pendingFor(projectId, objectId, requesterId, userId);
    const requester = await this.projects
      .resolve(this.db, projectId, requesterId)
      .catch(() => null);
    if (requester === null || !can(requester.role, "editProject")) {
      if (await this.claim(projectId, objectId, requesterId, pending)) {
        await this.settleQuietly(pending.request, "cancelled");
      }
      throw new ConflictError("The requester can no longer edit this project");
    }
    const requesterName = await this.userName(requesterId);
    const holderName = await this.userName(userId);
    if (!(await this.claim(projectId, objectId, requesterId, pending))) {
      throw new ConflictError("The request was withdrawn or already answered");
    }
    let holder: LockHolder;
    try {
      holder = await this.registry.transfer(projectId, objectId, userId, {
        actorId: requesterId,
        actorKind: "user",
        actorName: requesterName,
      });
    } catch (error) {
      // The lock was released, expired or taken meanwhile: the request is void.
      await this.settleQuietly(pending.request, "cancelled");
      if (error instanceof LockedError) throw new ConflictError("The lock has moved on");
      throw error;
    }
    // The lock has moved: telling the people involved is best effort.
    await this.settleQuietly(pending.request, "accepted");
    await this.notifyQuietly(requesterId, LOCK_REQUEST_ACCEPTED, {
      projectId,
      objectId,
      projectName: project.name,
      pageName: pending.request.pageName,
      holderName,
    });
    return { holder };
  }

  /** The holder keeps the lock; the requester is told. */
  async decline(
    projectId: string,
    objectId: string,
    requesterId: string,
    userId: string,
  ): Promise<void> {
    const { project } = await this.projects.resolve(this.db, projectId, userId);
    const pending = await this.pendingFor(projectId, objectId, requesterId, userId);
    const holderName = await this.userName(userId);
    if (!(await this.claim(projectId, objectId, requesterId, pending))) {
      throw new ConflictError("The request was withdrawn or already answered");
    }
    await this.settleQuietly(pending.request, "declined");
    await this.notifyQuietly(requesterId, LOCK_REQUEST_DECLINED, {
      projectId,
      objectId,
      projectName: project.name,
      pageName: pending.request.pageName,
      holderName,
    });
  }

  /** Tells a person whose lock an admin force released (agents have no inbox). */
  async notifyForceRelease(
    projectId: string,
    objectId: string,
    previous: LockHolder,
    byUserId: string,
  ): Promise<void> {
    if (previous.actorKind !== "user" || previous.actorId === byUserId) return;
    const { project } = await this.projects.resolve(this.db, projectId, byUserId);
    const payload: LockForceReleasedPayload = {
      projectId,
      objectId,
      projectName: project.name,
      pageName: null,
      byName: await this.userName(byUserId),
    };
    await this.notifications.notify(previous.actorId, LOCK_FORCE_RELEASED, payload);
  }

  /**
   * The pending request, answerable only by the holder it was sent to while they still hold the
   * lock: 409 once the lock was released or moved, 403 for anyone else.
   */
  private async pendingFor(
    projectId: string,
    objectId: string,
    requesterId: string,
    userId: string,
  ): Promise<Pending> {
    const raw = await this.redis.get(this.key(projectId, objectId, requesterId));
    if (raw === null) throw new NotFoundError("No pending request for this lock");
    const request = this.parse(raw);
    const holder = await this.registry.get(projectId, objectId);
    if (holder === null || holder.actorId !== request.holderId) {
      throw new ConflictError("The lock has moved on since this request was sent");
    }
    if (holder.actorKind !== "user" || holder.actorId !== userId) {
      throw new ForbiddenError("Only the holder of the lock can answer");
    }
    return { raw, request };
  }

  /** Removes the request if it is still the one read; false when a racing call got there first. */
  private async claim(
    projectId: string,
    objectId: string,
    requesterId: string,
    pending: Pending,
  ): Promise<boolean> {
    return this.swap(this.key(projectId, objectId, requesterId), pending.raw, "");
  }

  private async swap(key: string, expected: string, next: string): Promise<boolean> {
    return (await this.redis.eval(SWAP_REQUEST, 1, key, expected, next)) === 1;
  }

  private parse(raw: string): StoredRequest {
    return StoredRequest.parse(JSON.parse(raw));
  }

  /** Removes the request; returns it when it was still there. */
  private async take(
    projectId: string,
    objectId: string,
    requesterId: string,
  ): Promise<StoredRequest | null> {
    const raw = await this.redis.getdel(this.key(projectId, objectId, requesterId));
    return raw === null ? null : this.parse(raw);
  }

  /** Marks the holder's notification with the outcome, so it no longer offers to answer. */
  private async settle(pending: StoredRequest, resolution: LockRequestResolution): Promise<void> {
    if (pending.notificationId === null) return;
    await this.notifications.resolve(pending.holderId, pending.notificationId, { resolution });
  }

  /** `settle` once the outcome is decided: a failure is logged, not reported to the caller. */
  private async settleQuietly(
    pending: StoredRequest,
    resolution: LockRequestResolution,
  ): Promise<void> {
    try {
      await this.settle(pending, resolution);
    } catch (error) {
      this.logger.warn(`Lock request not settled: ${String(error)}`);
    }
  }

  private async notifyQuietly(
    userId: string,
    kind: string,
    payload: LockAnswerPayload,
  ): Promise<void> {
    try {
      await this.notifications.notify(userId, kind, payload);
    } catch (error) {
      this.logger.warn(`Lock answer not delivered: ${String(error)}`);
    }
  }

  private async userName(userId: string): Promise<string> {
    const [user] = await this.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new NotFoundError("User not found");
    return user.name;
  }
}
