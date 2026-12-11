import { Body, Controller, HttpCode, Inject, Param, Post } from "@nestjs/common";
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
}
