import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
} from "@nestjs/common";
import { docs, users, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { LockRegistry, type LockRedis } from "@virta/schema/lock-registry";
import { LockObjectId, type LockGrant, type LockHolder } from "@virta/schema/locks";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { LibrariesService } from "./libraries.service";

const IdParam = z.uuid();
const TokenBody = z.object({ token: z.string().min(1) });
type TokenBody = z.infer<typeof TokenBody>;

/**
 * Locks on the component sources of a library draft, scoped by the library like project locks
 * are by the project (the collab server enforces them the same way). Taking one needs the right
 * to edit workspace libraries.
 */
@Injectable()
export class LibraryLocksService {
  private readonly registry: LockRegistry;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) redis: LockRedis,
    @Inject(CONFIG) config: Config,
    @Inject(LibrariesService) private readonly libraries: LibrariesService,
  ) {
    this.registry = new LockRegistry(redis, { ttlSeconds: config.LOCK_TTL_SECONDS });
  }

  async acquire(libraryId: string, objectId: string, userId: string): Promise<LockGrant> {
    await this.libraries.resolveForEdit(this.db, libraryId, userId);
    const [doc] = await this.db
      .select({ id: docs.id })
      .from(docs)
      .where(and(eq(docs.id, objectId), eq(docs.ownerId, libraryId), eq(docs.kind, "component")));
    if (!doc) throw new NotFoundError("Lockable document not found in this library");
    const [user] = await this.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new NotFoundError("User not found");
    return this.registry.acquire(libraryId, objectId, {
      actorId: userId,
      actorKind: "user",
      actorName: user.name,
    });
  }

  async heartbeat(
    libraryId: string,
    objectId: string,
    userId: string,
    token: string,
  ): Promise<LockHolder> {
    await this.libraries.resolveForEdit(this.db, libraryId, userId);
    return this.registry.heartbeat(libraryId, objectId, userId, token);
  }

  /** Any member can release a lock they hold, even after losing edit rights. */
  async release(
    libraryId: string,
    objectId: string,
    userId: string,
    token: string,
  ): Promise<boolean> {
    await this.libraries.resolve(this.db, libraryId, userId);
    return this.registry.release(libraryId, objectId, userId, token);
  }

  async get(libraryId: string, objectId: string, userId: string): Promise<LockHolder | null> {
    await this.libraries.resolve(this.db, libraryId, userId);
    return this.registry.get(libraryId, objectId);
  }

  async list(
    libraryId: string,
    userId: string,
  ): Promise<{ objectId: string; holder: LockHolder }[]> {
    await this.libraries.resolve(this.db, libraryId, userId);
    return this.registry.listByProject(libraryId);
  }
}

/** The lock endpoints of a library draft, shaped like the project ones (10 · Multiplayer). */
@Controller("libraries/:id/locks")
export class LibraryLocksController {
  constructor(@Inject(LibraryLocksService) private readonly locks: LibraryLocksService) {}

  @Post(":objectId")
  @HttpCode(200)
  acquire(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @CurrentUser() userId: string,
  ): Promise<LockGrant> {
    return this.locks.acquire(libraryId, objectId, userId);
  }

  @Post(":objectId/heartbeat")
  @HttpCode(200)
  heartbeat(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @Body(new ZodValidationPipe(TokenBody)) body: TokenBody,
    @CurrentUser() userId: string,
  ): Promise<LockHolder> {
    return this.locks.heartbeat(libraryId, objectId, userId, body.token);
  }

  @Delete(":objectId")
  @HttpCode(200)
  async release(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @Body(new ZodValidationPipe(TokenBody)) body: TokenBody,
    @CurrentUser() userId: string,
  ): Promise<{ released: boolean }> {
    return { released: await this.locks.release(libraryId, objectId, userId, body.token) };
  }

  @Get()
  async list(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @CurrentUser() userId: string,
  ): Promise<{ locks: { objectId: string; holder: LockHolder }[] }> {
    return { locks: await this.locks.list(libraryId, userId) };
  }

  @Get(":objectId")
  async get(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @Param("objectId", new ZodValidationPipe(LockObjectId)) objectId: string,
    @CurrentUser() userId: string,
  ): Promise<{ holder: LockHolder | null }> {
    return { holder: await this.locks.get(libraryId, objectId, userId) };
  }
}
