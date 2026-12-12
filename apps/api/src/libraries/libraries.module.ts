import { Module } from "@nestjs/common";
import { AgentLibraryController } from "../agent-api/library.controller";
import { AssetsModule } from "../assets/assets.module";
import { AuditModule } from "../audit/audit.module";
import { CollabModule } from "../collab/collab.module";
import { ComponentsModule } from "../components/components.module";
import { ProjectsModule } from "../projects/projects.module";
import { CopyService } from "./copy.service";
import { InstanceRewriteService } from "./instance-rewrite.service";
import { LibrariesController, WorkspaceLibrariesController } from "./libraries.controller";
import { LibrariesService } from "./libraries.service";
import { LibraryContentService } from "./library-content";
import { LibraryLocksController, LibraryLocksService } from "./library-locks";
import { LinksController } from "./links.controller";
import { LinksService } from "./links.service";
import { PublishService } from "./publish.service";

@Module({
  imports: [AssetsModule, AuditModule, CollabModule, ProjectsModule, ComponentsModule],
  controllers: [
    AgentLibraryController,
    WorkspaceLibrariesController,
    LibrariesController,
    LibraryLocksController,
    LinksController,
  ],
  providers: [
    CopyService,
    InstanceRewriteService,
    LibrariesService,
    LibraryLocksService,
    PublishService,
    LibraryContentService,
    LinksService,
  ],
  exports: [LibrariesService],
})
export class LibrariesModule {}
