import { Body, Controller, Get, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ComponentId } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ComponentsService, type ComponentSourceDto } from "./components.service";

export const ProjectIdParam = z.uuid();

const CreateBody = z.object({ componentId: ComponentId });
type CreateBody = z.infer<typeof CreateBody>;

@Controller("projects/:id/components")
export class ComponentsController {
  constructor(@Inject(ComponentsService) private readonly components: ComponentsService) {}

  /**
   * Creates the source subdocument of a new, empty component master whose id the client picked,
   * before it writes the component in the project library; idempotent.
   */
  @Post()
  @HttpCode(201)
  create(
    @Param("id", new ZodValidationPipe(ProjectIdParam)) projectId: string,
    @Body(new ZodValidationPipe(CreateBody)) body: CreateBody,
    @CurrentUser() userId: string,
  ): Promise<ComponentSourceDto> {
    return this.components.create(projectId, body.componentId, userId);
  }

  /**
   * Instances of a component across every page and component of the project, opened or not: the
   * count to show before deleting or renaming it (07 · Component).
   */
  @Get(":componentId/instances")
  instances(
    @Param("id", new ZodValidationPipe(ProjectIdParam)) projectId: string,
    @Param("componentId") componentId: string,
    @CurrentUser() userId: string,
  ): Promise<{ instances: number }> {
    return this.components.instances(projectId, componentId, userId);
  }
}
