import { Module } from "@nestjs/common";
import { AssetsModule } from "../assets/assets.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { ProjectsModule } from "../projects/projects.module";
import { CommentNotifications } from "./comment-notifications";
import { CommentsController } from "./comments.controller";
import { CommentsService } from "./comments.service";
import {
  NotificationSettingsController,
  NotificationSettingsService,
} from "./notification-settings.controller";
import { ThreadsController } from "./threads.controller";
@Module({
  imports: [AssetsModule, ProjectsModule, NotificationsModule],
  controllers: [NotificationSettingsController, CommentsController, ThreadsController],
  exports: [NotificationSettingsService, CommentsService],
  providers: [NotificationSettingsService, CommentsService, CommentNotifications],
})
export class CommentsModule {}
