import { Module } from "@nestjs/common";
import { ProjectsModule } from "../projects/projects.module";
import { AssetJobsService } from "./asset-jobs.service";
import { AssetsController } from "./assets.controller";
import { AssetsService } from "./assets.service";

@Module({
  imports: [ProjectsModule],
  controllers: [AssetsController],
  providers: [AssetsService, AssetJobsService],
})
export class AssetsModule {}
