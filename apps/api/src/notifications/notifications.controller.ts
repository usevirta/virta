import { Controller, Get, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  NOTIFICATIONS_DEFAULT_LIMIT,
  NOTIFICATIONS_MAX_LIMIT,
  NotificationsService,
} from "./notifications.service";
import type { Notification, NotificationPage } from "@virta/schema/notifications";

const ListQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(NOTIFICATIONS_MAX_LIMIT)
    .default(NOTIFICATIONS_DEFAULT_LIMIT),
  cursor: z.string().min(1).max(256).optional(),
});

/** The signed-in user's own notifications; nobody can read or change someone else's. */
@Controller("notifications")
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get()
  list(
    @Query(new ZodValidationPipe(ListQuery)) query: z.infer<typeof ListQuery>,
    @CurrentUser() userId: string,
  ): Promise<NotificationPage> {
    return this.notifications.list(userId, query);
  }

  @Post("read-all")
  @HttpCode(200)
  async readAll(@CurrentUser() userId: string): Promise<{ updated: number }> {
    return { updated: await this.notifications.markAllRead(userId) };
  }

  @Post(":id/read")
  @HttpCode(200)
  read(
    @Param("id", new ZodValidationPipe(z.uuid())) id: string,
    @CurrentUser() userId: string,
  ): Promise<Notification> {
    return this.notifications.markRead(userId, id);
  }
}
