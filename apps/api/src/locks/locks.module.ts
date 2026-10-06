import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { ProjectsModule } from "../projects/projects.module";
import { LockService } from "./lock.service";
import { LocksController } from "./locks.controller";

@Module({
  imports: [ProjectsModule, AuditModule],
  controllers: [LocksController],
  providers: [LockService],
  exports: [LockService],
})
export class LocksModule {}
