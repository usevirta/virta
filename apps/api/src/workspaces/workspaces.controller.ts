import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { SlugSchema } from "./slug";
import { WorkspacesService, type WorkspaceDto } from "./workspaces.service";

export const WorkspaceIdParam = z.uuid();
const WorkspaceName = z.string().trim().min(1).max(80);

export const CreateWorkspaceBody = z
  .object({ name: WorkspaceName, slug: SlugSchema.optional() })
  .strict();
export const RenameWorkspaceBody = z.object({ name: WorkspaceName }).strict();

@Controller("workspaces")
@UseGuards(AuthGuard)
export class WorkspacesController {
  constructor(@Inject(WorkspacesService) private readonly workspaces: WorkspacesService) {}

  @Post()
  @HttpCode(201)
  create(
    @Body(new ZodValidationPipe(CreateWorkspaceBody)) body: z.infer<typeof CreateWorkspaceBody>,
    @CurrentUser() userId: string,
  ): Promise<WorkspaceDto> {
    return this.workspaces.create(userId, body);
  }

  @Get()
  list(@CurrentUser() userId: string): Promise<WorkspaceDto[]> {
    return this.workspaces.listForUser(userId);
  }

  @Patch(":id")
  rename(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Body(new ZodValidationPipe(RenameWorkspaceBody)) body: z.infer<typeof RenameWorkspaceBody>,
    @CurrentUser() userId: string,
  ): Promise<WorkspaceDto> {
    return this.workspaces.rename(id, userId, body.name);
  }
}
