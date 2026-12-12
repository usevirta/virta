import { Body, Controller, Header, Inject, Post, UseGuards } from "@nestjs/common";
import { can } from "@virta/schema";
import { exportJobs, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { exportRequest } from "@virta/schema/queues";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AgentScope, AgentSessionGuard, CurrentAgentSession } from "../agent-api/agent.guard";
import { Public } from "../auth/public.decorator";
import { RateLimiter } from "../auth/rate-limiter";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
import { enqueueSync, SyncRequest } from "../git/sync.controller";
import { STORAGE } from "../storage/storage.module";
import { ExportService } from "./export.service";
import { downloadStatus } from "./exports.controller";
import type { LiveAgentSession } from "@virta/schema/agent-sessions";
import type { ObjectStorage } from "@virta/schema/storage";

const poll = z.strictObject({ jobId: z.uuid() });

@Public()
@UseGuards(AgentSessionGuard)
@Controller("agent-actions/:sessionId")
export class AgentExportsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ExportService) private readonly service: ExportService,
    @Inject(STORAGE) private readonly storage: ObjectStorage,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}
  @Post("export.run")
  @AgentScope("export")
  async run(
    @CurrentAgentSession() { projectId, userId }: LiveAgentSession,
    @Body(new ZodValidationPipe(exportRequest)) input: z.infer<typeof exportRequest>,
  ) {
    return this.service.enqueue(projectId, userId, input, "agent");
  }
  @Post("git.push")
  @AgentScope(["git", "export"])
  async push(
    @CurrentAgentSession() { projectId, userId }: LiveAgentSession,
    @Body(
      new ZodValidationPipe(
        SyncRequest.refine(({ expected }) => !!expected, { path: ["expected"] }),
      ),
    )
    input: z.infer<typeof SyncRequest>,
  ) {
    return enqueueSync(this.db, this.service, projectId, userId, input, "agent");
  }
  @Post("export.status")
  @AgentScope("export")
  @Header("Cache-Control", "private, no-store")
  async status(
    @CurrentAgentSession() { projectId, userId }: LiveAgentSession,
    @Body(new ZodValidationPipe(poll)) input: z.infer<typeof poll>,
  ) {
    await this.limitStatus(userId);
    const { status, url, versionId, log } = await downloadStatus(
      this.db,
      this.service,
      this.storage,
      projectId,
      input.jobId,
      userId,
    );
    return { status, url, versionId, log };
  }

  private limitStatus(userId: string) {
    return this.limiter.hit({
      key: "agent-export-status:" + userId,
      limit: 120,
      windowSeconds: 60,
    });
  }

  @Post("git.status")
  @AgentScope(["git", "export"])
  @Header("Cache-Control", "private, no-store")
  async gitStatus(
    @CurrentAgentSession() { projectId, userId }: LiveAgentSession,
    @Body(new ZodValidationPipe(poll)) { jobId }: z.infer<typeof poll>,
  ) {
    await this.limitStatus(userId);
    const { role } = await this.service.access(projectId, userId);
    if (!can(role, "connectGitAndTokens")) throw new ForbiddenError();
    const [job] = await this.db
      .select()
      .from(exportJobs)
      .where(
        and(
          eq(exportJobs.id, jobId),
          eq(exportJobs.projectId, projectId),
          eq(exportJobs.target, "git"),
        ),
      );
    if (!job?.gitSync || job.gitSync.actorId !== userId) throw new NotFoundError();
    if (job.status === "failed" && job.log.endsWith("external_changes"))
      throw new ConflictError(
        "External commits in the Git destination. Retry with openPullRequest enabled.",
        { reason: "external_changes", proposePullRequest: true },
      );
    return {
      status: job.status,
      url: job.resultRef,
      sha: job.gitSync.sha,
      number: job.gitSync.number,
      versionId: job.versionId,
    };
  }
}
