import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { MembersController } from "./members.controller";
import { MembersService } from "./members.service";
import { WorkspacesController } from "./workspaces.controller";
import { WorkspacesService } from "./workspaces.service";

@Module({
  imports: [AuditModule],
  controllers: [WorkspacesController, MembersController],
  exports: [WorkspacesService, MembersService],
  providers: [WorkspacesService, MembersService],
})
export class WorkspacesModule {}
