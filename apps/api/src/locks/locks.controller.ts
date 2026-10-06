import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { LockObjectId, type LockGrant, type LockHolder } from "@virta/schema/locks";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { LockService } from "./lock.service";

const IdParam = z.uuid();
const TokenBody = z.object({ token: z.string().min(1) });
type TokenBody = z.infer<typeof TokenBody>;

@Controller("projects/:id/locks")
@UseGuards(AuthGuard)
export class LocksController {
  constructor(@Inject(LockService) private readonly locks: LockService) {}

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
    return { released: holder !== null, holder };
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
