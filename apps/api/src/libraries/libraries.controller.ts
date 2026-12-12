import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { ComponentId, LibraryPrefix } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { LibrariesService, type LibraryDto } from "./libraries.service";

const IdParam = z.uuid();
const Name = z.string().trim().min(1).max(120);
const CreateBody = z.object({ name: Name, prefix: LibraryPrefix.and(z.string().max(32)) });
type CreateBody = z.infer<typeof CreateBody>;
const RenameBody = z.object({ name: Name });
type RenameBody = z.infer<typeof RenameBody>;

/** Longest template, css or js a new master can be created with (the body limit is 100 kB). */
const InitialText = z.string().max(100_000);
const ComponentBody = z.object({
  componentId: ComponentId,
  source: z.object({ template: InitialText, css: InitialText, js: InitialText }).optional(),
});
type ComponentBody = z.infer<typeof ComponentBody>;

/** Workspace libraries of a workspace (07 · Global library). */
@Controller("workspaces/:id/libraries")
export class WorkspaceLibrariesController {
  constructor(@Inject(LibrariesService) private readonly libraries: LibrariesService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(IdParam)) workspaceId: string,
    @CurrentUser() userId: string,
  ): Promise<LibraryDto[]> {
    return this.libraries.list(workspaceId, userId);
  }

  /** 409 `conflict` when another library of the workspace has the prefix. */
  @Post()
  @HttpCode(201)
  create(
    @Param("id", new ZodValidationPipe(IdParam)) workspaceId: string,
    @Body(new ZodValidationPipe(CreateBody)) body: CreateBody,
    @CurrentUser() userId: string,
  ): Promise<LibraryDto> {
    return this.libraries.create(workspaceId, userId, body);
  }
}

@Controller("libraries/:id")
export class LibrariesController {
  constructor(@Inject(LibrariesService) private readonly libraries: LibrariesService) {}

  @Get()
  get(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @CurrentUser() userId: string,
  ): Promise<LibraryDto> {
    return this.libraries.get(libraryId, userId);
  }

  @Patch()
  rename(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @Body(new ZodValidationPipe(RenameBody)) body: RenameBody,
    @CurrentUser() userId: string,
  ): Promise<LibraryDto> {
    return this.libraries.rename(libraryId, userId, body.name);
  }

  /** 409 `conflict` while projects link the library. */
  @Delete()
  @HttpCode(200)
  async delete(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @CurrentUser() userId: string,
  ): Promise<{ deleted: true }> {
    await this.libraries.delete(libraryId, userId);
    return { deleted: true };
  }

  /**
   * Creates the source subdocument of a new component of the library draft, before the client
   * writes the component in the library document (idempotent, like the project endpoint).
   */
  @Post("components")
  @HttpCode(201)
  createComponent(
    @Param("id", new ZodValidationPipe(IdParam)) libraryId: string,
    @Body(new ZodValidationPipe(ComponentBody)) body: ComponentBody,
    @CurrentUser() userId: string,
  ): Promise<{ sourceDocId: string }> {
    return this.libraries.createComponentSource(libraryId, body.componentId, userId, body.source);
  }
}
