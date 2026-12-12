import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CreateLink, OpenLink, ShareLinksService } from "./share-links.service";
import type { Request } from "express";

const id = new ZodValidationPipe(z.uuid());
@Controller()
export class ShareLinksController {
  constructor(@Inject(ShareLinksService) private readonly service: ShareLinksService) {}
  @Get("projects/:id/share-links")
  list(@Param("id", id) project: string, @CurrentUser() user: string) {
    return this.service.list(project, user);
  }
  @Post("projects/:id/share-links")
  @Header("Cache-Control", "no-store")
  create(
    @Param("id", id) project: string,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(CreateLink)) input: z.infer<typeof CreateLink>,
  ) {
    return this.service.create(project, user, input);
  }
  @Delete("projects/:id/share-links/:linkId")
  @HttpCode(204)
  revoke(
    @Param("id", id) project: string,
    @CurrentUser() user: string,
    @Param("linkId", id) link: string,
  ) {
    return this.service.revoke(project, user, link);
  }
  @Public()
  @Post("share-links/open")
  @Header("Cache-Control", "no-store")
  @HttpCode(200)
  open(
    @Req() req: Request,
    @Body(new ZodValidationPipe(OpenLink)) input: z.infer<typeof OpenLink>,
  ) {
    return this.service.open(req, input);
  }
}
