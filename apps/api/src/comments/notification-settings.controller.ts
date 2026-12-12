import { Body, Injectable, Controller, Get, Inject, Patch } from "@nestjs/common";
import { CommentSettingsPatch, nextDigest } from "@virta/schema/comment-settings";
import { commentMail, users, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { and, eq, sql } from "drizzle-orm";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
@Injectable()
export class NotificationSettingsService {
  constructor(@Inject(DB) private readonly db: Db) {}
  async get(userId: string) {
    const [user] = await this.db
      .select({ settings: users.commentSettings })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new NotFoundError("Account not found");
    return user.settings;
  }
  update(userId: string, patch: CommentSettingsPatch, db: Pick<Db, "transaction"> = this.db) {
    return db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 1))`);
      const [user] = await tx
        .select({ settings: users.commentSettings })
        .from(users)
        .where(eq(users.id, userId))
        .for("update");
      if (!user) throw new NotFoundError("Account not found");
      const settings = { ...user.settings, ...patch };
      await tx.update(users).set({ commentSettings: settings }).where(eq(users.id, userId));
      if (settings.digest !== user.settings.digest || settings.hour !== user.settings.hour) {
        const dueAt = nextDigest(settings, new Date());
        const where = and(eq(commentMail.userId, userId), eq(commentMail.kind, "digest"));
        if (dueAt) await tx.update(commentMail).set({ dueAt }).where(where);
        else await tx.delete(commentMail).where(where);
      }
      return settings;
    });
  }
}
@Controller("me/notification-settings")
export class NotificationSettingsController {
  constructor(
    @Inject(NotificationSettingsService) private readonly settings: NotificationSettingsService,
  ) {}
  @Get()
  get(@CurrentUser() userId: string) {
    return this.settings.get(userId);
  }
  @Patch()
  update(
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(CommentSettingsPatch)) patch: CommentSettingsPatch,
  ) {
    return this.settings.update(userId, patch);
  }
}
