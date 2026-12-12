import { Module } from "@nestjs/common";
import { CollabModule } from "../collab/collab.module";
import { ProjectsModule } from "../projects/projects.module";
import { ComponentsController } from "./components.controller";
import { ComponentsService } from "./components.service";

@Module({
  imports: [ProjectsModule, CollabModule],
  controllers: [ComponentsController],
  providers: [ComponentsService],
  exports: [ComponentsService],
})
export class ComponentsModule {}
