import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { CollabModule } from "../collab/collab.module";
import { LibrariesController, WorkspaceLibrariesController } from "./libraries.controller";
import { LibrariesService } from "./libraries.service";
import { LibraryLocksController, LibraryLocksService } from "./library-locks";
import { PublishService } from "./publish.service";

@Module({
  imports: [AuditModule, CollabModule],
  controllers: [WorkspaceLibrariesController, LibrariesController, LibraryLocksController],
  providers: [LibrariesService, LibraryLocksService, PublishService],
  exports: [LibrariesService],
})
export class LibrariesModule {}
