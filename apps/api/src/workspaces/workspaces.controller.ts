import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put } from "@nestjs/common";
import { ImportOriginAllowlist } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { SlugSchema } from "./slug";
import { WorkspacesService, type ImportOriginsDto, type WorkspaceDto } from "./workspaces.service";

export const WorkspaceIdParam = z.uuid();
const WorkspaceName = z.string().trim().min(1).max(80);

export const CreateWorkspaceBody = z
  .object({ name: WorkspaceName, slug: SlugSchema.optional() })
  .strict();
export const RenameWorkspaceBody = z.object({ name: WorkspaceName }).strict();
export const ImportOriginsBody = z.object({ origins: ImportOriginAllowlist }).strict();

@Controller("workspaces")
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

  /** The import origin allowlist (M5-15): every member reads it, for the frames' CSP. */
  @Get(":id/import-origins")
  importOrigins(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @CurrentUser() userId: string,
  ): Promise<ImportOriginsDto> {
    return this.workspaces.importOrigins(id, userId);
  }

  /** Replaces the import origin allowlist; workspace admins only. */
  @Put(":id/import-origins")
  setImportOrigins(
    @Param("id", new ZodValidationPipe(WorkspaceIdParam)) id: string,
    @Body(new ZodValidationPipe(ImportOriginsBody)) body: z.infer<typeof ImportOriginsBody>,
    @CurrentUser() userId: string,
  ): Promise<ImportOriginsDto> {
    return this.workspaces.setImportOrigins(id, userId, body.origins);
  }
}
