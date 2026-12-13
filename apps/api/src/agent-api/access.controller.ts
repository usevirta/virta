import { Body, Controller, Inject, Post, UseGuards } from "@nestjs/common";
import { agentInputs } from "@virta/schema";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { GuestsService } from "../projects/guests.service";
import { OverridesService } from "../projects/overrides.service";
import { ProjectsService } from "../projects/projects.service";
import { MembersService } from "../workspaces/members.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { AgentGuard, AgentScope, CurrentAgent } from "./agent.guard";
import type { McpCredential } from "@virta/schema/oauth";
import type { z } from "zod";

type Input<K extends keyof typeof agentInputs> = z.output<(typeof agentInputs)[K]>;

@Public()
@UseGuards(AgentGuard)
@Controller("agent-api")
export class AgentAccessController {
  constructor(
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(GuestsService) private readonly guests: GuestsService,
    @Inject(OverridesService) private readonly overrides: OverridesService,
    @Inject(WorkspacesService) private readonly workspaces: WorkspacesService,
    @Inject(MembersService) private readonly members: MembersService,
  ) {}

  @Post("project.create")
  @AgentScope("projects")
  async projectCreate(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["project.create"])) input: Input<"project.create">,
  ) {
    const { id, slug } = await this.projects.create(workspaceId, userId, input, "agent");
    return { projectId: id, slug };
  }

  @Post("project.update")
  @AgentScope("projects")
  async projectUpdate(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["project.update"])) input: Input<"project.update">,
  ) {
    const { id, name } = await this.projects.rename(
      input.projectId,
      userId,
      input.name,
      workspaceId,
    );
    return { id, name };
  }

  @Post("project.archive")
  @AgentScope("projects")
  async projectArchive(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["project.archive"])) input: Input<"project.archive">,
  ) {
    const project = await this.projects.setArchived(
      input.projectId,
      userId,
      input.archived,
      workspaceId,
    );
    return { archived: project.archivedAt !== null };
  }

  @Post("guest.list")
  @AgentScope("guests")
  async guestList(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["guest.list"])) input: Input<"guest.list">,
  ) {
    return { guests: await this.guests.list(input.projectId, userId, workspaceId) };
  }

  @Post("guest.invite")
  @AgentScope("guests")
  async guestInvite(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["guest.invite"])) input: Input<"guest.invite">,
  ) {
    const guest = await this.guests.invite(input.projectId, userId, input, workspaceId);
    return { userId: guest.userId, permission: guest.permission, invited: true };
  }

  @Post("guest.update")
  @AgentScope("guests")
  guestUpdate(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["guest.update"])) input: Input<"guest.update">,
  ) {
    return this.guests.changePermission(
      input.projectId,
      userId,
      input.userId,
      input.permission,
      workspaceId,
    );
  }

  @Post("guest.remove")
  @AgentScope("guests")
  async guestRemove(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["guest.remove"])) input: Input<"guest.remove">,
  ) {
    await this.guests.remove(input.projectId, userId, input.userId, workspaceId);
    return { removed: true };
  }

  @Post("override.list")
  @AgentScope("overrides")
  async overrideList(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["override.list"])) input: Input<"override.list">,
  ) {
    return { overrides: await this.overrides.list(input.projectId, userId, workspaceId) };
  }

  @Post("override.set")
  @AgentScope("overrides")
  overrideSet(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["override.set"])) input: Input<"override.set">,
  ) {
    return this.overrides.set(input.projectId, userId, input.userId, input.role, workspaceId);
  }

  @Post("override.remove")
  @AgentScope("overrides")
  async overrideRemove(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["override.remove"])) input: Input<"override.remove">,
  ) {
    const removed = await this.overrides.clear(input.projectId, userId, input.userId, workspaceId);
    return { removed };
  }

  @Post("workspace.rename")
  @AgentScope("members")
  async workspaceRename(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["workspace.rename"])) input: Input<"workspace.rename">,
  ) {
    const { id, name } = await this.workspaces.rename(workspaceId, userId, input.name, "agent");
    return { id, name };
  }

  @Post("member.add")
  @AgentScope("members")
  async memberAdd(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["member.add"])) input: Input<"member.add">,
  ) {
    const member = await this.members.add(workspaceId, userId, input, "agent");
    return { userId: member.userId, role: member.role, invited: true };
  }

  @Post("member.setRole")
  @AgentScope("members")
  async memberSetRole(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["member.setRole"])) input: Input<"member.setRole">,
  ) {
    const member = await this.members.changeRole(
      workspaceId,
      userId,
      input.userId,
      input.role,
      "agent",
    );
    return { userId: member.userId, role: member.role };
  }

  @Post("member.resend")
  @AgentScope("members")
  async resend(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["member.resend"])) input: Input<"member.resend">,
  ) {
    await this.members.resend(workspaceId, userId, input.userId, input.inviteId, "agent");
    return { resent: true };
  }
  @Post("member.remove")
  @AgentScope("members")
  async memberRemove(
    @CurrentAgent() { workspaceId, userId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["member.remove"])) input: Input<"member.remove">,
  ) {
    await this.members.remove(workspaceId, userId, input.userId, "agent", input.inviteId);
    return { removed: true };
  }
}
