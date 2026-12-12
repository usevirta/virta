import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { CollabModule } from "../collab/collab.module";
import { ProjectsModule } from "../projects/projects.module";
import { RestoreController } from "./restore.controller";
import { RestoreService } from "./restore.service";
import { StateController } from "./state.controller";
import { VersionsController } from "./versions.controller";
import { VersionsService } from "./versions.service";
@Module({
  imports: [AuthModule, ProjectsModule, AuditModule, CollabModule],
  controllers: [VersionsController, StateController, RestoreController],
  providers: [VersionsService, RestoreService],
  exports: [VersionsService, RestoreService],
})
export class VersionsModule {}
