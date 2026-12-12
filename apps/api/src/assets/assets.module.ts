import { Module } from "@nestjs/common";
import { CollabModule } from "../collab/collab.module";
import { ProjectsModule } from "../projects/projects.module";
import { AgentUploadsController } from "./agent-uploads.controller";
import { AliasesController } from "./aliases.controller";
import { AliasesService } from "./aliases.service";
import { AssetJobsService } from "./asset-jobs.service";
import { AssetUrlsService } from "./asset-urls.service";
import { AssetsController } from "./assets.controller";
import { AssetsService } from "./assets.service";
import { SigningController } from "./signing.controller";
import { UsagesController } from "./usages.controller";
import { UsagesService } from "./usages.service";

@Module({
  imports: [ProjectsModule, CollabModule],
  controllers: [
    AssetsController,
    AgentUploadsController,
    SigningController,
    AliasesController,
    UsagesController,
  ],
  providers: [AssetsService, AssetJobsService, AssetUrlsService, AliasesService, UsagesService],
  exports: [AssetUrlsService, AssetsService, AliasesService, UsagesService],
})
export class AssetsModule {}
