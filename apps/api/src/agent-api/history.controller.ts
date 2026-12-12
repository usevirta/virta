import { Body, Controller, Inject, Post, UseGuards } from "@nestjs/common";
import { agentInputs, can } from "@virta/schema";
import { ForbiddenError } from "@virta/schema/errors";
import { AuditService } from "../audit/audit.service";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
import { LockRequestsService } from "../locks/lock-requests.service";
import { LockService } from "../locks/lock.service";
import { ProjectsService } from "../projects/projects.service";
import { RestoreService } from "../versions/restore.service";
import { VersionsService } from "../versions/versions.service";
import { AgentGuard, AgentScope, CurrentAgent } from "./agent.guard";
import type { Db } from "@virta/schema/db";
import type { McpCredential } from "@virta/schema/oauth";
import type { z } from "zod";

type Input<K extends keyof typeof agentInputs> = z.output<(typeof agentInputs)[K]>;

@Public()
@UseGuards(AgentGuard)
@Controller("agent-api")
export class HistoryController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(VersionsService) private readonly versions: VersionsService,
    @Inject(RestoreService) private readonly restores: RestoreService,
    @Inject(LockService) private readonly locks: LockService,
    @Inject(LockRequestsService) private readonly requests: LockRequestsService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}
  private async check(
    agent: McpCredential,
    projectId: string,
    permission: "view" | "editProject" | "manageMembers",
  ) {
    const { project, role } = await this.projects.resolve(this.db, projectId, agent.userId);
    if (project.workspaceId !== agent.workspaceId || !can(role, permission))
      throw new ForbiddenError();
  }

  @Post("version.get")
  @AgentScope("read")
  async get(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["version.get"])) input: Input<"version.get">,
  ) {
    await this.check(agent, input.projectId, "view");
    const { root, sources, differences } = await this.versions.state(
      input.projectId,
      input.versionId,
      agent.userId,
    );
    return { ...input, rootId: root.id, sourceCount: Object.keys(sources).length, differences };
  }

  @Post("version.update")
  @AgentScope("write")
  async update(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["version.update"]))
    { projectId, versionId, ...fields }: Input<"version.update">,
  ) {
    await this.check(agent, projectId, "editProject");
    return this.versions.change(projectId, versionId, agent.userId, fields, "agent");
  }

  @Post("version.delete")
  @AgentScope("write")
  async remove(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["version.delete"]))
    { projectId, versionId }: Input<"version.delete">,
  ) {
    await this.check(agent, projectId, "editProject");
    await this.versions.change(projectId, versionId, agent.userId, undefined, "agent");
    return { deleted: true };
  }

  @Post("version.restore")
  @AgentScope("write")
  async restore(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["version.restore"]))
    { projectId, versionId, requestId }: Input<"version.restore">,
  ) {
    await this.check(agent, projectId, "editProject");
    return this.restores.restore(projectId, versionId, agent.userId, requestId, "agent");
  }

  @Post("version.restoreStatus")
  @AgentScope("write")
  async status(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["version.restoreStatus"]))
    { projectId, requestId }: Input<"version.restoreStatus">,
  ) {
    await this.check(agent, projectId, "editProject");
    const result = await this.restores.agentStatus(projectId, agent.userId, requestId);
    if (result.status === "failed") return { requestId, status: "failed", error: "Restore failed" };
    if ("safetyId" in result) return { requestId, status: "ok", safetyVersionId: result.safetyId };
    return { requestId, status: "pending" };
  }

  @Post("lock.list")
  @AgentScope("read")
  async list(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["lock.list"])) { projectId }: Input<"lock.list">,
  ) {
    await this.check(agent, projectId, "view");
    const locks = await this.locks.list(projectId, agent.userId);
    return {
      locks: locks.map(({ objectId, holder }) => ({ objectId, holder, since: holder.since })),
    };
  }

  @Post("lock.request")
  @AgentScope("lock")
  async request(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["lock.request"]))
    { projectId, objectId, action, requesterId, ...fields }: Input<"lock.request">,
  ) {
    await this.check(agent, projectId, "editProject");
    const { userId } = agent;
    const record = () =>
      this.audit.record({
        workspaceId: agent.workspaceId,
        actorKind: "agent",
        actorId: userId,
        action: "agent.action",
        target: "lock.request",
        meta: { projectId, objectId, action, requesterId: requesterId ?? userId },
      });
    switch (action) {
      case "request": {
        const result = await this.requests.request(projectId, objectId, userId, fields);
        await record();
        return { status: "requested", ...result };
      }
      case "cancel":
        if (!(await this.requests.cancel(projectId, objectId, userId))) return { status: "absent" };
        await record();
        return { status: "cancelled" };
      case "accept": {
        const result = await this.requests.accept(projectId, objectId, requesterId!, userId);
        await record();
        return { status: "accepted", ...result };
      }
      case "decline":
        await this.requests.decline(projectId, objectId, requesterId!, userId);
        await record();
        return { status: "declined" };
    }
  }

  @Post("lock.forceRelease")
  @AgentScope("members")
  async force(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["lock.forceRelease"]))
    { projectId, objectId }: Input<"lock.forceRelease">,
  ) {
    await this.check(agent, projectId, "manageMembers");
    const previous = await this.locks.forceRelease(projectId, objectId, agent.userId, "agent");
    if (previous)
      await this.requests.notifyForceRelease(projectId, objectId, previous, agent.userId);
    return { released: previous !== null };
  }
}
