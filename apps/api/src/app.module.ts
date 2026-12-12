import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AccessEventsModule } from "./access/access-events.module";
import { AgentActionsController } from "./agent-actions.controller";
import { AgentAccessController } from "./agent-api/access.controller";
import { AgentApiController } from "./agent-api/agent-api.controller";
import { AgentProjectController } from "./agent-api/agent-project.controller";
import { CollaborationController } from "./agent-api/collaboration.controller";
import { AgentGitController } from "./agent-api/git.controller";
import { HistoryController } from "./agent-api/history.controller";
import { WorkshopService } from "./agent-api/workshop.service";
import { AgentRenderService } from "./agent-render.service";
import { ApiTokensModule } from "./api-tokens/api-tokens.module";
import { AssetsModule } from "./assets/assets.module";
import { AuditModule } from "./audit/audit.module";
import { AuthModule } from "./auth/auth.module";
import { CollabModule } from "./collab/collab.module";
import { CommentsModule } from "./comments/comments.module";
import { DomainExceptionFilter } from "./common/errors";
import { RequestContextMiddleware } from "./common/request-context";
import { ComponentsModule } from "./components/components.module";
import { ConfigModule } from "./config/config.module";
import { DbModule } from "./db/db.module";
import { AgentExportsController } from "./exports/agent-exports.controller";
import { ExportsModule } from "./exports/exports.module";
import { FigmaImportController } from "./figma/figma-import.controller";
import { ConnectionsController, GitConnections } from "./git/connections.controller";
import { HealthModule } from "./health/health.module";
import { I18nModule } from "./i18n/i18n.module";
import { GitImportsController } from "./imports/git-imports.controller";
import { GitImportsService } from "./imports/git-imports.service";
import { LibrariesModule } from "./libraries/libraries.module";
import { LocksModule } from "./locks/locks.module";
import { MailModule } from "./mail/mail.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { OAuthServerModule } from "./oauth-server/oauth-server.module";
import { PagesModule } from "./pages/pages.module";
import { ProjectsModule } from "./projects/projects.module";
import { RedisModule } from "./redis/redis.module";
import { StorageModule } from "./storage/storage.module";
import { ThumbnailsModule } from "./thumbnails/thumbnails.module";
import { UsersModule } from "./users/users.module";
import { VersionsModule } from "./versions/versions.module";
import { WorkspacesModule } from "./workspaces/workspaces.module";

@Module({
  imports: [
    ConfigModule,
    CollabModule,
    DbModule,
    RedisModule,
    StorageModule,
    AccessEventsModule,
    HealthModule,
    AuditModule,
    I18nModule,
    MailModule,
    UsersModule,
    AuthModule,
    WorkspacesModule,
    ApiTokensModule,
    OAuthServerModule,
    ProjectsModule,
    PagesModule,
    VersionsModule,
    ExportsModule,
    ThumbnailsModule,
    AssetsModule,
    CommentsModule,
    ComponentsModule,
    LibrariesModule,
    LocksModule,
    NotificationsModule,
  ],
  controllers: [
    GitImportsController,
    FigmaImportController,
    AgentActionsController,
    AgentApiController,
    AgentAccessController,
    HistoryController,
    CollaborationController,
    AgentExportsController,
    AgentGitController,
    AgentProjectController,
    ConnectionsController,
  ],
  providers: [
    AgentRenderService,
    WorkshopService,
    GitConnections,
    GitImportsService,
    { provide: APP_FILTER, useClass: DomainExceptionFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes("*path");
  }
}
