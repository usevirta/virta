import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { AuthModule } from "../auth/auth.module";
import { CollabModule } from "../collab/collab.module";
import { ProjectsModule } from "../projects/projects.module";
import { ExportsController } from "./exports.controller";

@Module({
  imports: [AuthModule, ProjectsModule, AuditModule, CollabModule],
  controllers: [ExportsController],
})
export class ExportsModule {}
