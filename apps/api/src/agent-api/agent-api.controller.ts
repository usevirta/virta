import { Body, Controller, Inject, Post, UseGuards } from "@nestjs/common";
import { agentInputs, IMPORT_ORIGIN_ALLOWLIST_MAX } from "@virta/schema";
import { AuditService } from "../audit/audit.service";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { MembersService } from "../workspaces/members.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { AgentGuard, AgentScope, CurrentAgent } from "./agent.guard";
import type { McpCredential } from "@virta/schema/oauth";
import type { z } from "zod";

@Public()
@UseGuards(AgentGuard)
@Controller("agent-api")
export class AgentApiController {
  constructor(
    @Inject(WorkspacesService) private readonly workspaces: WorkspacesService,
    @Inject(MembersService) private readonly members: MembersService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @Post("session.whoami")
  @AgentScope("read")
  identity(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["session.whoami"])) _input: unknown,
  ) {
    const { userId, workspaceId, role, scopes, kind, clientName } = agent;
    return { userId, workspaceId, role, scopes, credentialKind: kind, clientName };
  }

  @Post("workspace.get")
  @AgentScope("read")
  async workspace(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["workspace.get"])) _input: unknown,
  ) {
    const { id, name, slug, role } = await this.workspaces.getForMember(workspaceId, userId);
    const { origins } = await this.workspaces.importOrigins(workspaceId, userId);
    return {
      id,
      name,
      slug,
      role,
      importOrigins: origins,
      limits: { importOrigins: IMPORT_ORIGIN_ALLOWLIST_MAX },
    };
  }

  @Post("member.list")
  @AgentScope("read")
  async list(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["member.list"]))
    input: z.infer<(typeof agentInputs)["member.list"]>,
  ) {
    const rows = await this.members.list(workspaceId, userId, input);
    const members = rows
      .slice(0, input.limit)
      .map(({ userId, name, email, role }) => ({ userId, name, email, role }));
    return {
      members,
      ...(input.includeDirectory
        ? { directory: await this.members.directory(workspaceId, userId) }
        : {}),
      nextCursor: rows.length > input.limit ? members.at(-1)?.userId : null,
    };
  }

  @Post("audit.list")
  @AgentScope("members")
  async history(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["audit.list"]))
    input: z.infer<(typeof agentInputs)["audit.list"]>,
  ) {
    const { items, nextCursor } = await this.audit.listForAdmin(workspaceId, userId, input);
    return { entries: items, nextCursor };
  }
}
