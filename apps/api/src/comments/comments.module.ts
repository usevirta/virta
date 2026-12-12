import { Module } from "@nestjs/common";
import { AssetsModule } from "../assets/assets.module";
import { ProjectsModule } from "../projects/projects.module";
import { CommentsController } from "./comments.controller";
import { CommentsService } from "./comments.service";
import { ThreadsController } from "./threads.controller";
@Module({
  imports: [AssetsModule, ProjectsModule],
  controllers: [CommentsController, ThreadsController],
  providers: [CommentsService],
})
export class CommentsModule {}
