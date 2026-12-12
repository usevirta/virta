import { Body, Controller, Headers, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { can } from "@virta/schema";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { assets, assetUploads, type Db } from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
import { AssetUrlsService } from "./asset-urls.service";
import { ConfirmBody, UploadRequestBody } from "./assets.controller";
import { AssetsService, type ConfirmInput, type UploadInput } from "./assets.service";

/** Service calls authenticate with the proof of a live, project-bound agent session. */
@Public()
@Controller("agent-uploads/:sessionId")
export class AgentUploadsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AssetsService) private readonly assets: AssetsService,
    @Inject(AssetUrlsService) private readonly urls: AssetUrlsService,
  ) {}
  private async actor(id: string, header: unknown, scope: "read" | "write") {
    if (typeof header !== "string" || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header))
      throw new ForbiddenError();
    const live = await findLiveAgentSession(this.db, id, { secret: header.slice(7) });
    if (
      !live ||
      !live.scopes.includes(scope) ||
      !can(live.projectRole, scope === "write" ? "editProject" : "view")
    )
      throw new ForbiddenError();
    return live;
  }
  @Post("urls")
  @HttpCode(200)
  async sign(
    @Param("sessionId", new ZodValidationPipe(z.uuid())) id: string,
    @Headers("authorization") authorization: unknown,
    @Body(new ZodValidationPipe(z.strictObject({ ids: z.array(z.uuid()).min(1).max(200) })))
    body: { ids: string[] },
  ) {
    const live = await this.actor(id, authorization, "read");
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
    return this.urls.sign(live.projectId, live.userId, {
      ids: rows.map((row) => row.id),
      aliases: [],
    });
  }
  @Post("request")
  @HttpCode(200)
  async request(
    @Param("sessionId", new ZodValidationPipe(z.uuid())) id: string,
    @Headers("authorization") authorization: unknown,
    @Body(new ZodValidationPipe(UploadRequestBody)) body: UploadInput,
  ) {
    const live = await this.actor(id, authorization, "write");
    if (body.projectId !== live.projectId) throw new ForbiddenError();
    return this.assets.requestUpload(body, live.userId, true);
  }
  @Post("confirm")
  async confirm(
    @Param("sessionId", new ZodValidationPipe(z.uuid())) id: string,
    @Headers("authorization") authorization: unknown,
    @Body(new ZodValidationPipe(ConfirmBody)) body: ConfirmInput,
  ) {
    const live = await this.actor(id, authorization, "write");
    const [upload] = await this.db
      .select({ id: assetUploads.id })
      .from(assetUploads)
      .where(
        and(
          eq(assetUploads.id, body.uploadId),
          eq(assetUploads.createdBy, live.userId),
          eq(assetUploads.projectId, live.projectId),
          eq(assetUploads.workspaceId, live.workspaceId),
        ),
      );
    if (!upload) throw new NotFoundError("Upload not found");
    return this.assets.confirm(body, live.userId);
  }
}
