import { Body, Controller, Headers, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { assets, assetUploads, type Db } from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { agentActor, sessionActor } from "../auth/agent-actor";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
import { AssetUrlsService } from "./asset-urls.service";
import { ConfirmBody, UploadRequestBody } from "./assets.controller";
import { AssetsService, type ConfirmInput, type UploadInput } from "./assets.service";

/** Service calls authenticate with the proof of a live, target-bound agent session. */
@Public()
@Controller("agent-uploads/:sessionId")
export class AgentUploadsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AssetsService) private readonly assets: AssetsService,
    @Inject(AssetUrlsService) private readonly urls: AssetUrlsService,
  ) {}
  @Post("urls")
  @HttpCode(200)
  async sign(
    @Param("sessionId", new ZodValidationPipe(z.uuid())) id: string,
    @Headers("authorization") authorization: unknown,
    @Body(new ZodValidationPipe(z.strictObject({ ids: z.array(z.uuid()).min(1).max(200) })))
    body: { ids: string[] },
  ) {
    const live = await agentActor(this.db, id, authorization, "read");
    const rows = await this.db
      .select({ id: assets.id })
      .from(assets)
      .where(
        and(
          eq(assets.workspaceId, live.workspaceId),
          eq(assets.projectId, live.projectId),
          inArray(assets.id, body.ids),
        ),
      );
    const signed = await this.urls.sign(live.projectId, live.userId, {
      ids: rows.map((row) => row.id),
      aliases: [],
    });
    return { ...signed, limits: this.assets.limits() };
  }
  @Post("request")
  @HttpCode(200)
  async request(
    @Param("sessionId", new ZodValidationPipe(z.uuid())) id: string,
    @Headers("authorization") authorization: unknown,
    @Body(new ZodValidationPipe(UploadRequestBody)) body: UploadInput,
  ) {
    const live = await sessionActor(this.db, id, authorization);
    if (live.projectId !== null && !live.scopes.includes("write")) throw new ForbiddenError();
    if (
      live.projectId === null
        ? body.libraryId !== live.libraryId || body.kind !== "icon"
        : body.projectId !== live.projectId
    )
      throw new ForbiddenError();
    return this.assets.requestUpload(body, live.userId, true);
  }
  @Post("confirm")
  async confirm(
    @Param("sessionId", new ZodValidationPipe(z.uuid())) id: string,
    @Headers("authorization") authorization: unknown,
    @Body(new ZodValidationPipe(ConfirmBody)) body: ConfirmInput,
  ) {
    const live = await sessionActor(this.db, id, authorization);
    if (live.projectId !== null && !live.scopes.includes("write")) throw new ForbiddenError();
    const [upload] = await this.db
      .select({ id: assetUploads.id })
      .from(assetUploads)
      .where(
        and(
          eq(assetUploads.id, body.uploadId),
          eq(assetUploads.createdBy, live.userId),
          live.projectId === null
            ? eq(assetUploads.libraryId, live.libraryId)
            : eq(assetUploads.projectId, live.projectId),
          eq(assetUploads.workspaceId, live.workspaceId),
        ),
      );
    if (!upload) throw new NotFoundError("Upload not found");
    return this.assets.confirm(body, live.userId);
  }
}
