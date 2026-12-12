import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { gitConnections, type Db } from "@virta/schema/db";
import { and, eq } from "drizzle-orm";
import { DB } from "../db/db.module";
import { ExportService } from "../exports/export.service";
import { VersionsService } from "../versions/versions.service";
import type { Subscription } from "rxjs";

@Injectable()
export class AutoSyncListener implements OnModuleInit, OnModuleDestroy {
  private readonly pending = new Set<Promise<void>>();
  private timer?: NodeJS.Timeout;
  private retry: Promise<void> | undefined;
  private subscription?: Subscription;
  private readonly logger = new Logger(AutoSyncListener.name);
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(VersionsService) private readonly versions: VersionsService,
    @Inject(ExportService) private readonly exports: ExportService,
  ) {}
  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.retry) return;
      this.retry = this.exports
        .retryAutoSyncs()
        .catch((error: unknown) =>
          this.logger.error({
            message: "Automatic sync retry failed",
            reason: error instanceof Error ? error.name : "unknown",
          }),
        )
        .finally(() => {
          this.retry = undefined;
        });
    }, 10000);
    this.timer.unref();
    this.subscription = this.versions.namedVersionCreated.subscribe(
      ({ projectId, versionId, actorId, name, actorKind }) => {
        const task = this.sync(projectId, versionId, actorId, name, actorKind)
          .catch((error: unknown) => {
            this.logger.error({
              message: "Named version sync failed",
              projectId,
              versionId,
              reason: error instanceof Error ? error.name : "unknown",
            });
          })
          .finally(() => this.pending.delete(task));
        this.pending.add(task);
      },
    );
  }
  async onModuleDestroy() {
    this.subscription?.unsubscribe();
    clearInterval(this.timer);
    await Promise.all([...this.pending, this.retry]);
  }
  private async sync(
    projectId: string,
    versionId: string,
    actorId: string,
    message: string,
    actorKind: "agent" | "user",
  ) {
    const [connection] = await this.db
      .select()
      .from(gitConnections)
      .where(
        and(
          eq(gitConnections.projectId, projectId),
          eq(gitConnections.provider, "github"),
          eq(gitConnections.autoSync, true),
        ),
      );
    if (!connection?.installationRef) return;
    const { id, repo, branch, pathPrefix, exportProfile } = connection;
    await this.exports.enqueue(
      projectId,
      actorId,
      {
        target: "git",
        profile: exportProfile,
        versionId,
        options: { assetMode: "local" },
        gitSync: {
          connectionId: id,
          repo,
          branch,
          pathPrefix,
          actorId,
          message,
          pullRequest: false,
          automatic: true,
        },
      },
      actorKind,
    );
  }
}
