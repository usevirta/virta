import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { CollabModule } from "../collab/collab.module";
import { SyncController } from "../git/sync.controller";
import { ProjectsModule } from "../projects/projects.module";
import { ExportService } from "./export.service";
import { ExportsController } from "./exports.controller";

@Module({
  imports: [AuthModule, ProjectsModule, AuditModule, CollabModule],
  providers: [ExportService],
  controllers: [ExportsController, SyncController],
})
export class ExportsModule {}
