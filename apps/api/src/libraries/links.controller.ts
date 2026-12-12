import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from "@nestjs/common";
import { CopyPrefix, ComponentId } from "@virta/schema";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ShareAccess } from "../share-links/share-context";
import { CopyService, type CopyOptions } from "./copy.service";
import {
  LinksService,
  type LinkDto,
  type LinkedLibraryDto,
  type LinkUpdatesDto,
} from "./links.service";

const CopyBody = z.object({
  versionId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  prefix: CopyPrefix,
  replace: z.boolean(),
});
const IdParam = z.uuid();
const LinkBody = z.object({ libraryId: z.uuid() });
type LinkBody = z.infer<typeof LinkBody>;
const PinBody = z.object({ versionId: z.uuid() });
type PinBody = z.infer<typeof PinBody>;

/** Workspace libraries linked to a project (07 · Global library, M5-12). */
@Controller("projects/:id/libraries")
export class LinksController {
  constructor(
    @Inject(LinksService) private readonly links: LinksService,
    @Inject(CopyService) private readonly copies: CopyService,
  ) {}

  @Get(":libraryId/versions/:versionId/copy-preview")
  preview(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("libraryId", new ZodValidationPipe(IdParam)) libraryId: string,
    @Param("versionId", new ZodValidationPipe(IdParam)) versionId: string,
    @CurrentUser() userId: string,
  ) {
    return this.copies.preview(projectId, libraryId, versionId, userId);
  }

  @Post(":libraryId/copy")
  copy(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("libraryId", new ZodValidationPipe(IdParam)) libraryId: string,
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(CopyBody)) input: CopyOptions,
  ) {
    return this.copies.copy(projectId, libraryId, userId, input);
  }

  @Get()
  list(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @CurrentUser() userId: string,
  ): Promise<LinkDto[]> {
    return this.links.list(projectId, userId);
  }

  /** Content of the linked libraries at the versions the project reads them at. */
  @ShareAccess()
  @Get("content")
  content(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @CurrentUser() userId: string,
  ): Promise<LinkedLibraryDto[]> {
    return this.links.linked(projectId, userId);
  }

  /** Links at the latest version; 409 without a published version or when already linked. */
  @Post()
  @HttpCode(201)
  link(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Body(new ZodValidationPipe(LinkBody)) body: LinkBody,
    @CurrentUser() userId: string,
  ): Promise<LinkDto> {
    return this.links.link(projectId, userId, body.libraryId);
  }

  @Delete(":libraryId")
  @HttpCode(204)
  unlink(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("libraryId", new ZodValidationPipe(IdParam)) libraryId: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    return this.links.unlink(projectId, userId, libraryId);
  }

  @Get(":libraryId/updates")
  updates(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("libraryId", new ZodValidationPipe(IdParam)) libraryId: string,
    @CurrentUser() userId: string,
  ): Promise<LinkUpdatesDto> {
    return this.links.updates(projectId, userId, libraryId);
  }

  @Get(":libraryId/usage")
  usage(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("libraryId", new ZodValidationPipe(IdParam)) libraryId: string,
    @CurrentUser() userId: string,
  ): Promise<{ instances: number }> {
    return this.links.usage(projectId, userId, libraryId);
  }

  /** Moves the link to a version and drops the component pins ("Accept all" with the latest). */
  @Put(":libraryId/pin")
  pin(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("libraryId", new ZodValidationPipe(IdParam)) libraryId: string,
    @Body(new ZodValidationPipe(PinBody)) body: PinBody,
    @CurrentUser() userId: string,
  ): Promise<LinkDto> {
    return this.links.pin(projectId, userId, libraryId, body.versionId);
  }

  /** Accepts the latest version of one component. */
  @Post(":libraryId/components/:componentId/accept")
  @HttpCode(200)
  accept(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("libraryId", new ZodValidationPipe(IdParam)) libraryId: string,
    @Param("componentId", new ZodValidationPipe(ComponentId)) componentId: string,
    @CurrentUser() userId: string,
  ): Promise<LinkDto> {
    return this.links.accept(projectId, userId, libraryId, componentId);
  }
}
