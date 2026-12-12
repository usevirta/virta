import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { ProjectsModule } from "../projects/projects.module";
import { LockRequestsService } from "./lock-requests.service";
import { LockService } from "./lock.service";
import { LocksController } from "./locks.controller";

@Module({
  imports: [ProjectsModule, AuditModule, NotificationsModule],
  controllers: [LocksController],
  providers: [LockService, LockRequestsService],
  exports: [LockService, LockRequestsService],
})
export class LocksModule {}
