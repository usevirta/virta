import { Module } from "@nestjs/common";
import { ProjectsModule } from "../projects/projects.module";
import { AliasesController } from "./aliases.controller";
import { AliasesService } from "./aliases.service";
import { AssetJobsService } from "./asset-jobs.service";
import { AssetUrlsService } from "./asset-urls.service";
import { AssetsController } from "./assets.controller";
import { AssetsService } from "./assets.service";
import { SigningController } from "./signing.controller";

@Module({
  imports: [ProjectsModule],
  controllers: [AssetsController, SigningController, AliasesController],
  providers: [AssetsService, AssetJobsService, AssetUrlsService, AliasesService],
})
export class AssetsModule {}
