import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from "@nestjs/common";
import { ComponentId } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ComponentsService, type ComponentSourceDto } from "./components.service";
import type { Request, Response } from "express";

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
   * Instances of every component of the project, by component id, in one pass over its sources:
   * the counts the components panel shows. Sent with an etag of the state counted, so a client
   * asking again with `If-None-Match` gets a 304 while nothing changed.
   */
  @Get("instance-counts")
  async instanceCounts(
    @Param("id", new ZodValidationPipe(ProjectIdParam)) projectId: string,
    @CurrentUser() userId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { etag, counts } = await this.components.instanceCounts(projectId, userId);
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "private, no-cache");
    // Compared weakly: a proxy that compresses the body may have marked it `W/`.
    const strong = (tag: string) => tag.trim().replace(/^W\//, "");
    const known = req.headers["if-none-match"]?.split(",").map(strong);
    if (known?.includes(strong(etag))) res.status(304).end();
    else res.json(counts);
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
