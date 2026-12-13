import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from "@nestjs/common";
import { CreateProjectBody, RenameBody as RenameProjectBody } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ShareAccess } from "../share-links/share-context";
import { ProjectsService, type ProjectDto } from "./projects.service";

export const StarBody = z.strictObject({ starred: z.boolean() });
const IdParam = z.uuid();
export { CreateProjectBody, RenameProjectBody };

export const ListProjectsQuery = z
  .object({ archived: z.enum(["true", "false"]).default("false") })
  .strict();

@Controller()
export class ProjectsController {
  constructor(@Inject(ProjectsService) private readonly projects: ProjectsService) {}

  @Post("workspaces/:id/projects")
  @HttpCode(201)
  create(
    @Param("id", new ZodValidationPipe(IdParam)) workspaceId: string,
    @Body(new ZodValidationPipe(CreateProjectBody)) body: z.infer<typeof CreateProjectBody>,
    @CurrentUser() userId: string,
  ): Promise<ProjectDto> {
    return this.projects.create(workspaceId, userId, body);
  }

  @Get("workspaces/:id/projects")
  list(
    @Param("id", new ZodValidationPipe(IdParam)) workspaceId: string,
    @Query(new ZodValidationPipe(ListProjectsQuery)) query: z.infer<typeof ListProjectsQuery>,
    @CurrentUser() userId: string,
  ): Promise<ProjectDto[]> {
    return this.projects.list(workspaceId, userId, query.archived === "true");
  }

  @ShareAccess()
  @Get("projects/:id")
  get(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<ProjectDto> {
    return this.projects.open(id, userId);
  }

  @Patch("projects/:id/star")
  star(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @Body(new ZodValidationPipe(StarBody)) body: z.infer<typeof StarBody>,
    @CurrentUser() userId: string,
  ) {
    return this.projects.setStar(id, userId, body.starred);
  }

  @Patch("projects/:id")
  rename(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @Body(new ZodValidationPipe(RenameProjectBody)) body: z.infer<typeof RenameProjectBody>,
    @CurrentUser() userId: string,
  ): Promise<ProjectDto> {
    return this.projects.rename(id, userId, body.name);
  }

  @Post("projects/:id/archive")
  @HttpCode(200)
  archive(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<ProjectDto> {
    return this.projects.setArchived(id, userId, true);
  }

  @Post("projects/:id/unarchive")
  @HttpCode(200)
  unarchive(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<ProjectDto> {
    return this.projects.setArchived(id, userId, false);
  }
}
