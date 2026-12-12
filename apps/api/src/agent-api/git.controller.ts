import { Body, Controller, Header, Inject, Post, UseGuards } from "@nestjs/common";
import { agentInputs, SaveGitSettings } from "@virta/schema";

import { Public } from "../auth/public.decorator";
import { toValidationError, ZodValidationPipe } from "../common/zod-validation.pipe";
import { GitConnections } from "../git/connections.controller";
import { AgentGuard, AgentScope, CurrentAgent } from "./agent.guard";
import type { McpCredential } from "@virta/schema/oauth";
import type { z } from "zod";

type Input<K extends keyof typeof agentInputs> = z.output<(typeof agentInputs)[K]>;

@Public()
@UseGuards(AgentGuard)
@Controller("agent-api")
export class AgentGitController {
  constructor(@Inject(GitConnections) private readonly settings: GitConnections) {}
  @Post("git.get")
  @Header("Cache-Control", "no-store")
  @AgentScope("git")
  async get(
    @CurrentAgent() { userId, workspaceId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["git.get"])) { projectId }: Input<"git.get">,
  ) {
    const state = await this.settings.get(projectId, userId, workspaceId);
    const repositories = await this.settings.repositories(projectId, userId, workspaceId);
    return { ...state, repositories };
  }
  @Post("git.connect")
  @AgentScope("git")
  connect(
    @CurrentAgent() { userId, workspaceId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["git.connect"]))
    { projectId, path, profile, ...input }: Input<"git.connect">,
  ) {
    const settings = SaveGitSettings.safeParse({
      ...input,
      pathPrefix: path,
      exportProfile: profile,
    });
    if (!settings.success) throw toValidationError(settings.error);
    return this.settings.save(projectId, userId, settings.data, workspaceId);
  }
  @Post("git.disconnect")
  @AgentScope("git")
  async disconnect(
    @CurrentAgent() { userId, workspaceId }: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["git.disconnect"]))
    { projectId }: Input<"git.disconnect">,
  ) {
    await this.settings.disconnect(projectId, userId, workspaceId);
    return { disconnected: true };
  }
}
