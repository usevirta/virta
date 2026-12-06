import { Module } from "@nestjs/common";
import { CollabModule } from "../collab/collab.module";
import { ProjectsModule } from "../projects/projects.module";
import { PagesController } from "./pages.controller";
import { PagesService } from "./pages.service";

@Module({
  imports: [ProjectsModule, CollabModule],
  controllers: [PagesController],
  providers: [PagesService],
})
export class PagesModule {}
