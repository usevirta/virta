import { Body, Controller, Headers, Inject, Param, Post } from "@nestjs/common";
import { renderRequest } from "@virta/schema/queues";
import { z } from "zod";
import { AgentRenderService } from "./agent-render.service";
import { agentActor } from "./auth/agent-actor";
import { Public } from "./auth/public.decorator";
import { CommentsService } from "./comments/comments.service";
import { ThreadInput, CommentInput } from "./comments/contracts";
import { ZodValidationPipe } from "./common/zod-validation.pipe";
import { DB } from "./db/db.module";
import { versionInput } from "./versions/versions.controller";
import { VersionsService } from "./versions/versions.service";
import type { Db } from "@virta/schema/db";

const target = z.strictObject({ threadId: z.uuid() });
const reply = CommentInput.extend(target.shape);
const sessionId = new ZodValidationPipe(z.uuid());

// The session proof determines both the project and the acting user on every call.
@Public()
@Controller("agent-actions/:sessionId")
export class AgentActionsController {
  constructor(
    @Inject(AgentRenderService) private readonly renders: AgentRenderService,
    @Inject(DB) private readonly db: Db,
    @Inject(CommentsService) private readonly comments: CommentsService,
    @Inject(VersionsService) private readonly versions: VersionsService,
  ) {}
  @Post("render")
  async render(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(renderRequest)) input: z.infer<typeof renderRequest>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "read");
    const result = await this.renders.render(projectId, userId, input);
    await agentActor(this.db, id, auth, "read");
    return result;
  }
  @Post("comment.create")
  async create(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(ThreadInput)) input: ThreadInput,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "comment");
    return this.comments.post(projectId, userId, input, "agent");
  }
  @Post("comment.reply")
  async reply(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(reply)) input: z.infer<typeof reply>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "comment");
    return this.comments.post(projectId, userId, input, "agent");
  }
  @Post("comment.resolve")
  async resolve(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(target)) input: z.infer<typeof target>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "comment");
    return this.comments.status({ projectId, ...input }, userId, "resolved");
  }
  @Post("version.create")
  async version(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(versionInput.strict())) input: z.infer<typeof versionInput>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "write");
    return this.versions.create(projectId, userId, input, "agent");
  }
}
