import { randomUUID } from "node:crypto";
import { Controller, Get, Header, HttpCode, Inject, Param, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { RestoreService } from "./restore.service";
import { uuid } from "./versions.controller";
@Controller("projects/:id/versions/:version/restore")
export class RestoreController {
  constructor(@Inject(RestoreService) private readonly service: RestoreService) {}
  @Post()
  @HttpCode(202)
  async restore(
    @Param("id", uuid) projectId: string,
    @Param("version", uuid) versionId: string,
    @CurrentUser() userId: string,
    @Query("requestId", new ZodValidationPipe(z.uuid().optional()))
    requestId: string = randomUUID(),
  ) {
    return this.service.restore(projectId, versionId, userId, requestId);
  }
  @Get(":requestId")
  @Header("Cache-Control", "private, no-store")
  async status(
    @Param("id", uuid) projectId: string,
    @Param("version", uuid) versionId: string,
    @CurrentUser() userId: string,
    @Param("requestId", uuid) requestId: string,
  ) {
    return this.service.status(projectId, versionId, userId, requestId);
  }
}
