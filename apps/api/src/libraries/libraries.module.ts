import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { LibrariesController, WorkspaceLibrariesController } from "./libraries.controller";
import { LibrariesService } from "./libraries.service";
import { LibraryLocksController, LibraryLocksService } from "./library-locks";

@Module({
  imports: [AuditModule],
  controllers: [WorkspaceLibrariesController, LibrariesController, LibraryLocksController],
  providers: [LibrariesService, LibraryLocksService],
  exports: [LibrariesService],
})
export class LibrariesModule {}
