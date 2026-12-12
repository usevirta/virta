import { Body, Controller, Get, Inject, Patch } from "@nestjs/common";
import { CommentSettingsPatch, nextDigest } from "@virta/schema/comment-settings";
import { commentMail, users, type Db } from "@virta/schema/db";
import { NotFoundError } from "@virta/schema/errors";
import { and, eq, sql } from "drizzle-orm";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
@Controller("me/notification-settings")
export class NotificationSettingsController {
  constructor(@Inject(DB) private readonly db: Db) {}
  @Get()
  async get(@CurrentUser() userId: string) {
    const [user] = await this.db
      .select({ settings: users.commentSettings })
      .from(users)
      .where(eq(users.id, userId));
    if (!user) throw new NotFoundError("Account not found");
    return user.settings;
  }
  @Patch()
  update(
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(CommentSettingsPatch)) patch: CommentSettingsPatch,
  ) {
    return this.db.transaction(async (tx) => {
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
