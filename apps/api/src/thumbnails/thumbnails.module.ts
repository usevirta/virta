import { Module } from "@nestjs/common";
import { ProjectsModule } from "../projects/projects.module";
import { ThumbnailsController } from "./thumbnails.controller";

@Module({ imports: [ProjectsModule], controllers: [ThumbnailsController] })
export class ThumbnailsModule {}
