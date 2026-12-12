import { Body, Controller, Headers, Inject, Param, Post, UseGuards } from "@nestjs/common";
import { commentActions, workshopVote, workshopTimer } from "@virta/schema";
import { renderRequest, replayRequest } from "@virta/schema/queues";
import { z } from "zod";
import { AgentScope, AgentSessionGuard, CurrentAgentSession } from "./agent-api/agent.guard";
import { WorkshopService } from "./agent-api/workshop.service";
import { AgentRenderService } from "./agent-render.service";
import { agentActor } from "./auth/agent-actor";
import { Public } from "./auth/public.decorator";
import { CommentsService } from "./comments/comments.service";
import { ThreadInput, CommentInput } from "./comments/contracts";
import { ZodValidationPipe } from "./common/zod-validation.pipe";
import { DB } from "./db/db.module";
import { versionInput } from "./versions/versions.controller";
import { VersionsService } from "./versions/versions.service";
import type { LiveAgentSession } from "@virta/schema/agent-sessions";
import type { Db } from "@virta/schema/db";

const target = z.strictObject({ threadId: z.uuid() });
const reply = CommentInput.extend(target.shape);
const sessionId = new ZodValidationPipe(z.uuid());

// The session proof determines both the project and the acting user on every call.
@Public()
@Controller("agent-actions/:sessionId")
export class AgentActionsController {
  constructor(
    @Inject(WorkshopService) private readonly workshop: WorkshopService,
    @Inject(AgentRenderService) private readonly renders: AgentRenderService,
    @Inject(DB) private readonly db: Db,
    @Inject(CommentsService) private readonly comments: CommentsService,
    @Inject(VersionsService) private readonly versions: VersionsService,
  ) {}
  @Post("snapshot.replay")
  @UseGuards(AgentSessionGuard)
  @AgentScope("write")
  async replay(
    @CurrentAgentSession() { projectId, userId }: LiveAgentSession,
    @Body(new ZodValidationPipe(replayRequest)) input: z.infer<typeof replayRequest>,
  ) {
    return this.renders.render(projectId, userId, input);
  }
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
  @Post("comment.people")
  async people(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(commentActions["comment.people"]))
    _input: z.infer<(typeof commentActions)["comment.people"]>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "read");
    return { people: await this.comments.people(projectId, userId) };
  }
  @Post("comment.markRead")
  async markRead(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(commentActions["comment.markRead"]))
    input: z.infer<(typeof commentActions)["comment.markRead"]>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "read");
    await this.comments.read({ projectId, ...input }, userId);
    return { read: true };
  }
  @Post("comment.reopen")
  async reopen(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(commentActions["comment.reopen"]))
    input: z.infer<(typeof commentActions)["comment.reopen"]>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "comment");
    return this.comments.status({ projectId, ...input }, userId, "open");
  }
  @Post("comment.update")
  async update(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(commentActions["comment.update"]))
    input: z.infer<(typeof commentActions)["comment.update"]>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "comment");
    return this.comments.change(
      { projectId, threadId: input.threadId, commentId: input.commentId },
      userId,
      input.body ? { kind: "edit", body: input.body } : { kind: "delete" },
      "agent",
    );
  }
  @Post("comment.react")
  async react(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(commentActions["comment.react"]))
    input: z.infer<(typeof commentActions)["comment.react"]>,
  ) {
    const { projectId, userId } = await agentActor(this.db, id, auth, "comment");
    return this.comments.change(
      { projectId, threadId: input.threadId, commentId: input.commentId },
      userId,
      { kind: "reaction", emoji: input.emoji, add: input.on },
      "agent",
    );
  }
  @Post("workshop.vote")
  async vote(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(workshopVote)) input: z.infer<typeof workshopVote>,
  ) {
    return this.workshop.run(id, auth, { kind: "vote", ...input });
  }
  @Post("workshop.timer")
  async timer(
    @Param("sessionId", sessionId) id: string,
    @Headers("authorization") auth: unknown,
    @Body(new ZodValidationPipe(workshopTimer)) input: z.infer<typeof workshopTimer>,
  ) {
    return this.workshop.run(id, auth, { kind: "timer", ...input });
  }
}
