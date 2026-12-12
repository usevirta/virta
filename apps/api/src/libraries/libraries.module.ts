import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { CollabModule } from "../collab/collab.module";
import { ComponentsModule } from "../components/components.module";
import { ProjectsModule } from "../projects/projects.module";
import { LibrariesController, WorkspaceLibrariesController } from "./libraries.controller";
import { LibrariesService } from "./libraries.service";
import { LibraryContentService } from "./library-content";
import { LibraryLocksController, LibraryLocksService } from "./library-locks";
import { LinksController } from "./links.controller";
import { LinksService } from "./links.service";
import { PublishService } from "./publish.service";

@Module({
  imports: [AuditModule, CollabModule, ProjectsModule, ComponentsModule],
  controllers: [
    WorkspaceLibrariesController,
    LibrariesController,
    LibraryLocksController,
    LinksController,
  ],
  providers: [
    LibrariesService,
    LibraryLocksService,
    PublishService,
    LibraryContentService,
    LinksService,
  ],
  exports: [LibrariesService],
})
export class LibrariesModule {}
