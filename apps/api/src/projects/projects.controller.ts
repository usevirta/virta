import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { SlugSchema } from "../workspaces/slug";
import { ProjectsService, type ProjectDto } from "./projects.service";

const IdParam = z.uuid();
const ProjectName = z.string().trim().min(1).max(80);

export const CreateProjectBody = z
  .object({ name: ProjectName, slug: SlugSchema.optional() })
  .strict();
export const RenameProjectBody = z.object({ name: ProjectName }).strict();
export const ListProjectsQuery = z
  .object({ archived: z.enum(["true", "false"]).default("false") })
  .strict();

@Controller()
@UseGuards(AuthGuard)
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

  @Get("projects/:id")
  get(
    @Param("id", new ZodValidationPipe(IdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<ProjectDto> {
    return this.projects.get(id, userId);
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
