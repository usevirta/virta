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
  Query,
} from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { VersionsService, type VersionQuery } from "./versions.service";

export const uuid = new ZodValidationPipe(z.uuid());
export const versionInput = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).optional(),
});
const renameInput = versionInput.extend({ description: versionInput.shape.description.nullable() });
const query = z.object({
  kind: z.enum(["auto", "named"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z
    .string()
    .max(100)
    .transform((s) => s.split("~"))
    .pipe(z.tuple([z.iso.datetime(), z.uuid()]))
    .transform(([time, id]) => ({ time, id }))
    .optional(),
});

@Controller("projects/:id/versions")
export class VersionsController {
  constructor(@Inject(VersionsService) private readonly service: VersionsService) {}
  @Post()
  create(
    @Param("id", uuid) id: string,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(versionInput)) body: z.infer<typeof versionInput>,
  ) {
    return this.service.create(id, user, body);
  }
  @Get()
  list(
    @Param("id", uuid) id: string,
    @CurrentUser() user: string,
    @Query(new ZodValidationPipe(query)) filters: VersionQuery,
  ) {
    return this.service.list(id, user, filters);
  }
  @Patch(":version")
  @HttpCode(204)
  rename(
    @Param("id", uuid) id: string,
    @Param("version", uuid) version: string,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(renameInput)) body: z.infer<typeof renameInput>,
  ) {
    return this.service.change(id, version, user, body);
  }
  @Delete(":version")
  @HttpCode(204)
  remove(
    @Param("id", uuid) id: string,
    @Param("version", uuid) version: string,
    @CurrentUser() user: string,
  ) {
    return this.service.change(id, version, user);
  }
}
