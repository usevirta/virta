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
import { ASSET_ALIAS_PATTERN } from "@virta/schema/storage/keys";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { AliasesService, type AliasDto, type AliasPatch } from "./aliases.service";

/** Project ids in the lowercase form Postgres returns, so events name the project one way. */
const ProjectId = z.uuid().transform((id) => id.toLowerCase());

/** `asset://@<alias>` names, without the `@`: letters, digits, `-` and `_`. */
const Alias = z
  .string()
  .regex(ASSET_ALIAS_PATTERN, "Use 1 to 128 letters, digits, hyphens or underscores");

export const CreateAliasBody = z.object({ alias: Alias, assetId: z.uuid() }).strict();
export const UpdateAliasBody = z
  .object({ alias: Alias.optional(), assetId: z.uuid().optional() })
  .strict()
  .refine((body) => body.alias !== undefined || body.assetId !== undefined, {
    message: "Give a new alias, a new asset or both",
    path: ["alias"],
  });

@Controller("projects/:id/asset-aliases")
export class AliasesController {
  constructor(@Inject(AliasesService) private readonly aliases: AliasesService) {}

  @Get()
  list(
    @Param("id", new ZodValidationPipe(ProjectId)) projectId: string,
    @CurrentUser() userId: string,
  ): Promise<AliasDto[]> {
    return this.aliases.list(projectId, userId);
  }

  @Post()
  @HttpCode(201)
  create(
    @Param("id", new ZodValidationPipe(ProjectId)) projectId: string,
    @Body(new ZodValidationPipe(CreateAliasBody)) body: AliasDto,
    @CurrentUser() userId: string,
  ): Promise<AliasDto> {
    return this.aliases.create(projectId, userId, body);
  }

  /** Renames the alias, points it at another asset ("replace file"), or both. */
  @Patch(":alias")
  update(
    @Param("id", new ZodValidationPipe(ProjectId)) projectId: string,
    @Param("alias", new ZodValidationPipe(Alias)) alias: string,
    @Body(new ZodValidationPipe(UpdateAliasBody)) body: AliasPatch,
    @CurrentUser() userId: string,
  ): Promise<AliasDto> {
    return this.aliases.update(projectId, userId, alias, body);
  }

  @Delete(":alias")
  @HttpCode(204)
  async remove(
    @Param("id", new ZodValidationPipe(ProjectId)) projectId: string,
    @Param("alias", new ZodValidationPipe(Alias)) alias: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    await this.aliases.remove(projectId, userId, alias);
  }
}
