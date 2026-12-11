import { Module } from "@nestjs/common";
import { ProjectsModule } from "../projects/projects.module";
import { AssetJobsService } from "./asset-jobs.service";
import { AssetUrlsService } from "./asset-urls.service";
import { AssetsController } from "./assets.controller";
import { AssetsService } from "./assets.service";
import { SigningController } from "./signing.controller";

@Module({
  imports: [ProjectsModule],
  controllers: [AssetsController, SigningController],
  providers: [AssetsService, AssetJobsService, AssetUrlsService],
})
export class AssetsModule {}
