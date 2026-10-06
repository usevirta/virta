import { Controller, HttpCode, Inject, Param, Post, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { PagesService, type PageSourceDto } from "./pages.service";

const IdParam = z.uuid();

@Controller("projects/:id/pages")
@UseGuards(AuthGuard)
export class PagesController {
  constructor(@Inject(PagesService) private readonly pages: PagesService) {}

  /** Creates the source subdocument of a new, empty page. */
  @Post()
  @HttpCode(201)
  create(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @CurrentUser() userId: string,
  ): Promise<PageSourceDto> {
    return this.pages.create(projectId, userId);
  }

  /** Creates the source subdocument of a page duplicate, copying `sourceDocId`. */
  @Post(":sourceDocId/duplicate")
  @HttpCode(201)
  duplicate(
    @Param("id", new ZodValidationPipe(IdParam)) projectId: string,
    @Param("sourceDocId", new ZodValidationPipe(IdParam)) sourceDocId: string,
    @CurrentUser() userId: string,
  ): Promise<PageSourceDto> {
    return this.pages.duplicate(projectId, sourceDocId, userId);
  }
}
