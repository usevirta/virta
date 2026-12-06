import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { GuestsController } from "./guests.controller";
import { GuestsService } from "./guests.service";
import { ProjectsController } from "./projects.controller";
import { ProjectsService } from "./projects.service";

@Module({
  imports: [AuditModule],
  controllers: [ProjectsController, GuestsController],
  providers: [ProjectsService, GuestsService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
