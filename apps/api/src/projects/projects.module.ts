import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { ShareLinksController } from "../share-links/share-links.controller";
import { ShareLinksService } from "../share-links/share-links.service";
import { GuestsController } from "./guests.controller";
import { GuestsService } from "./guests.service";
import { OverridesController } from "./overrides.controller";
import { OverridesService } from "./overrides.service";
import { ProjectsController } from "./projects.controller";
import { ProjectsService } from "./projects.service";

@Module({
  imports: [AuditModule],
  controllers: [ShareLinksController, ProjectsController, GuestsController, OverridesController],
  providers: [ShareLinksService, ProjectsService, GuestsService, OverridesService],
  exports: [ProjectsService, GuestsService, OverridesService, ShareLinksService],
})
export class ProjectsModule {}
