import { Body, Controller, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { ASSET_ALIAS_PATTERN, ASSET_VARIANTS } from "@virta/schema/storage/keys";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ShareAccess } from "../share-links/share-context";
import { AssetUrlsService, type AssetUrlsDto, type AssetUrlsInput } from "./asset-urls.service";

/** Largest batch one request may sign: a frame rarely references more than a few dozen assets. */
export const MAX_ASSET_URL_REFS = 200;

/** `asset://@<alias>` names, without the `@`. */
const Alias = z.string().regex(ASSET_ALIAS_PATTERN, "Expected an asset alias");

export const AssetUrlsBody = z
  .object({
    ids: z.array(z.uuid()).max(MAX_ASSET_URL_REFS).default([]),
    aliases: z.array(Alias).max(MAX_ASSET_URL_REFS).default([]),
    variant: z.enum(ASSET_VARIANTS).optional(),
  })
  .strict()
  .refine((body) => body.ids.length + body.aliases.length <= MAX_ASSET_URL_REFS, {
    message: `At most ${MAX_ASSET_URL_REFS} references per request`,
    path: ["ids"],
  });

@ShareAccess()
@Controller("projects/:id/asset-urls")
export class SigningController {
  constructor(@Inject(AssetUrlsService) private readonly urls: AssetUrlsService) {}

  /**
   * Signed render origin URLs for asset ids and project aliases, one entry per reference: an
   * unknown or forbidden reference never fails the batch.
   */
  @Post()
  @HttpCode(200)
  sign(
    @Param("id", new ZodValidationPipe(z.uuid())) projectId: string,
    @Body(new ZodValidationPipe(AssetUrlsBody)) body: AssetUrlsInput,
    @CurrentUser() userId: string,
  ): Promise<AssetUrlsDto> {
    return this.urls.sign(projectId, userId, body);
  }
}
