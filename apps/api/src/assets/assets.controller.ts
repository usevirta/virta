import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { assetKind } from "@virta/schema/db";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import {
  AssetsService,
  type AssetDto,
  type AssetLimits,
  type AssetStatusDto,
  type AssetOwner,
  type ConfirmInput,
  type UploadInput,
  type UploadTicket,
} from "./assets.service";

const Owner = {
  projectId: z.uuid().optional(),
  libraryId: z.uuid().optional(),
};

const exactlyOneOwner = (value: { projectId?: string; libraryId?: string }) =>
  (value.projectId === undefined) !== (value.libraryId === undefined);
const ownerMessage = {
  message: "Give exactly one of projectId and libraryId",
  path: ["projectId"],
};

const FileFields = {
  ...Owner,
  name: z.string().trim().min(1).max(255),
  mime: z.string().trim().toLowerCase().min(1).max(255),
  size: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  sha256: z
    .string()
    .toLowerCase()
    .regex(/^[0-9a-f]{64}$/, "Expected a hex SHA-256 digest"),
  kind: z.enum(assetKind.enumValues),
};

const Dimension = z.number().int().min(1).max(100_000).optional();

export const UploadRequestBody = z
  .object(FileFields)
  .strict()
  .refine(exactlyOneOwner, ownerMessage);
export const ConfirmBody = z
  .object({ uploadId: z.uuid(), width: Dimension, height: Dimension })
  .strict();
export const StatusesBody = z
  .object({ ids: z.array(z.uuid().toLowerCase()).min(1).max(100) })
  .strict();
export const ListAssetsQuery = z.object(Owner).strict().refine(exactlyOneOwner, ownerMessage);

@Controller("assets")
export class AssetsController {
  constructor(@Inject(AssetsService) private readonly assets: AssetsService) {}

  /** Deduplicated (`exists`) or a presigned PUT (`upload`); confirm afterwards in both cases. */
  @Post("upload-requests")
  @HttpCode(200)
  requestUpload(
    @Body(new ZodValidationPipe(UploadRequestBody)) body: UploadInput,
    @CurrentUser() userId: string,
  ): Promise<UploadTicket> {
    return this.assets.requestUpload(body, userId);
  }

  /** Verifies the upload and creates the asset row; a retry returns the same asset. */
  @Post("confirm")
  @HttpCode(201)
  confirm(
    @Body(new ZodValidationPipe(ConfirmBody)) body: ConfirmInput,
    @CurrentUser() userId: string,
  ): Promise<AssetDto> {
    return this.assets.confirm(body, userId);
  }

  /** Largest accepted upload per kind, from configuration. */
  @Get("limits")
  limits(): AssetLimits {
    return this.assets.limits();
  }

  /** Status of assets the caller uploaded, rejected ones included (pending SVGs end up so). */
  @Post("statuses")
  @HttpCode(200)
  statuses(
    @Body(new ZodValidationPipe(StatusesBody)) body: { ids: string[] },
    @CurrentUser() userId: string,
  ): Promise<AssetStatusDto[]> {
    return this.assets.statuses(body.ids, userId);
  }

  /** Deletes a project asset and its aliases (edit rights); library assets answer 409. */
  @Delete(":id")
  @HttpCode(204)
  remove(
    @Param("id", new ZodValidationPipe(z.uuid().toLowerCase())) assetId: string,
    @CurrentUser() userId: string,
  ): Promise<void> {
    return this.assets.remove(assetId, userId);
  }

  @Get()
  list(
    @Query(new ZodValidationPipe(ListAssetsQuery)) query: AssetOwner,
    @CurrentUser() userId: string,
  ): Promise<AssetDto[]> {
    return this.assets.list(query, userId);
  }
}
