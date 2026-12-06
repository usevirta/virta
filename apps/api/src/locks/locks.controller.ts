import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { LockObjectId, type LockGrant, type LockHolder } from "@virta/schema/locks";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { LockRequestsService } from "./lock-requests.service";
import { LockService } from "./lock.service";

const IdParam = z.uuid();
const TokenBody = z.object({ token: z.string().min(1) });
type TokenBody = z.infer<typeof TokenBody>;
const RequestBody = z.object({
  message: z.string().max(500).optional(),
  /** The page name as the requester sees it, shown to the holder. */
  pageName: z.string().max(200).optional(),
});
type RequestBody = z.infer<typeof RequestBody>;

@Controller("projects/:id/locks")
export class LocksController {
  constructor(
    @Inject(LockService) private readonly locks: LockService,
    @Inject(LockRequestsService) private readonly requests: LockRequestsService,
  ) {}

  /** Acquires or renews; 423 `locked` with holder and since when someone else holds it. */
  @Post(":objectId")
  @HttpCode(200)
  acquire(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @CurrentUser() userId: string,
  ): Promise<LockGrant> {
    return this.locks.acquire(projectId, objectId, userId);
  }

  @Post(":objectId/heartbeat")
  @HttpCode(200)
  heartbeat(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @Body(new ZodValidationPipe(TokenBody)) body: TokenBody,
    @CurrentUser() userId: string,
  ): Promise<LockHolder> {
    return this.locks.heartbeat(projectId, objectId, userId, body.token);
  }

  /** Admin override; audited. Declared before the holder release so `force-release` is not an id. */
  @Post(":objectId/force-release")
  @HttpCode(200)
  async forceRelease(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @CurrentUser() userId: string,
  ): Promise<{ released: boolean; holder: LockHolder | null }> {
    const holder = await this.locks.forceRelease(projectId, objectId, userId);
    if (holder !== null)
      await this.requests.notifyForceRelease(projectId, objectId, holder, userId);
    return { released: holder !== null, holder };
  }

  /** Asks the holder for control (editors); the holder gets a notification. */
  @Post(":objectId/requests")
  @HttpCode(200)
  request(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @Body(new ZodValidationPipe(RequestBody)) body: RequestBody,
    @CurrentUser() userId: string,
  ): Promise<{ holder: LockHolder }> {
    return this.requests.request(projectId, objectId, userId, body);
  }

  /** Withdraws the caller's own pending request. */
  @Delete(":objectId/requests")
  @HttpCode(200)
  async cancelRequest(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @CurrentUser() userId: string,
  ): Promise<{ cancelled: boolean }> {
    return { cancelled: await this.requests.cancel(projectId, objectId, userId) };
  }

  /** The holder hands the lock to the requester. */
  @Post(":objectId/requests/:requesterId/accept")
  @HttpCode(200)
  accept(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @Param("requesterId", new ZodValidationPipe(IdParam)) requesterId: string,
    @CurrentUser() userId: string,
  ): Promise<{ holder: LockHolder }> {
    return this.requests.accept(projectId, objectId, requesterId, userId);
  }

  /** The holder keeps the lock; the requester is notified. */
  @Post(":objectId/requests/:requesterId/decline")
  @HttpCode(200)
  async decline(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @Param("requesterId", new ZodValidationPipe(IdParam)) requesterId: string,
    @CurrentUser() userId: string,
  ): Promise<{ declined: true }> {
    await this.requests.decline(projectId, objectId, requesterId, userId);
    return { declined: true };
  }

  @Delete(":objectId")
  @HttpCode(200)
  async release(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @Body(new ZodValidationPipe(TokenBody)) body: TokenBody,
    @CurrentUser() userId: string,
  ): Promise<{ released: boolean }> {
    return { released: await this.locks.release(projectId, objectId, userId, body.token) };
  }

  /** Every live lock of the project, one read for clients that show many holders. */
  @Get()
  async list(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @CurrentUser() userId: string,
  ): Promise<{ locks: { objectId: string; holder: LockHolder }[] }> {
    return { locks: await this.locks.list(projectId, userId) };
  }

  @Get(":objectId")
  async get(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @CurrentUser() userId: string,
  ): Promise<{ holder: LockHolder | null }> {
    return { holder: await this.locks.get(projectId, objectId, userId) };
  }
}
