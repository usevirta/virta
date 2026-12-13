import { Body, Controller, Inject, Post, UseGuards } from "@nestjs/common";
import { agentInputs, can } from "@virta/schema";
import { ForbiddenError } from "@virta/schema/errors";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
import { CopyService } from "../libraries/copy.service";
import { LibrariesService, type LibraryDto } from "../libraries/libraries.service";
import { LinksService } from "../libraries/links.service";
import { PublishService } from "../libraries/publish.service";
import { ProjectsService } from "../projects/projects.service";
import { AgentGuard, AgentScope, CurrentAgent, SensitiveAgentAction } from "./agent.guard";
import type { Db } from "@virta/schema/db";
import type { McpCredential } from "@virta/schema/oauth";
import type { z } from "zod";

type Input<K extends keyof typeof agentInputs> = z.output<(typeof agentInputs)[K]>;

@Public()
@UseGuards(AgentGuard)
@Controller("agent-api")
export class AgentLibraryController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(LibrariesService) private readonly libraries: LibrariesService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(PublishService) private readonly publish: PublishService,
    @Inject(LinksService) private readonly links: LinksService,
    @Inject(CopyService) private readonly copies: CopyService,
  ) {}

  private async visibleProjects({ workspaceId, userId }: McpCredential) {
    const projects = await this.projects.list(workspaceId, userId, false);
    return projects
      .filter((p) => p.workspaceId === workspaceId && can(p.role, "view"))
      .map((p) => p.id);
  }

  private async summary(agent: McpCredential, row: LibraryDto, includeChanges = false) {
    const { id, name, latestVersion, linkedProjects, role } = row;
    if (row.workspaceId !== agent.workspaceId || !can(role, "view")) throw new ForbiddenError();
    const draft = agent.scopes.includes("library") && can(role, "editGlobalLibrary");
    if (includeChanges && !draft) throw new ForbiddenError("Library draft access required");
    const changes = draft ? await this.publish.changes(id, agent.userId) : null;
    return {
      id,
      name,
      latestVersion,
      linkedProjects,
      hasDraftChanges: changes ? changes.changes.length > 0 : null,
      ...(includeChanges ? { changes } : {}),
    };
  }

  private async requireEditor(agent: McpCredential, libraryId: string) {
    const { library } = await this.libraries.resolveForEdit(this.db, libraryId, agent.userId);
    if (library.workspaceId !== agent.workspaceId) throw new ForbiddenError();
  }

  @Post("library.create")
  @AgentScope("library")
  async createLibrary(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.create"])) input: Input<"library.create">,
  ) {
    const row = await this.libraries.create(
      agent.workspaceId,
      agent.userId,
      input,
      undefined,
      false,
      "agent",
    );
    return { libraryId: row.id };
  }

  @Post("library.update")
  @AgentScope("library")
  async updateLibrary(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.update"])) input: Input<"library.update">,
  ) {
    await this.requireEditor(agent, input.libraryId);
    await this.libraries.rename(input.libraryId, agent.userId, input.name, "agent");
    return this.get(agent, { libraryId: input.libraryId });
  }

  @Post("library.delete")
  @AgentScope("library")
  async deleteLibrary(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.delete"])) input: Input<"library.delete">,
  ) {
    await this.requireEditor(agent, input.libraryId);
    await this.libraries.delete(input.libraryId, agent.userId, "agent");
    return { deleted: true };
  }

  @Post("library.addComponent")
  @AgentScope("library")
  async addComponent(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.addComponent"]))
    input: Input<"library.addComponent">,
  ) {
    await this.requireEditor(agent, input.libraryId);
    return this.libraries.createComponentSource(
      input.libraryId,
      input.componentId,
      agent.userId,
      input.source,
    );
  }

  @Post("library.publish")
  @AgentScope("libraryPublish")
  async publishLibrary(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.publish"])) input: Input<"library.publish">,
  ) {
    await this.requireEditor(agent, input.libraryId);
    const { id, number, changes } = await this.publish.publish(
      input.libraryId,
      agent.userId,
      input.notes,
      "agent",
    );
    return { versionId: id, number, changes };
  }

  @Post("library.list")
  @AgentScope("read")
  async list(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.list"])) _input: unknown,
  ) {
    const rows = await this.libraries.list(
      agent.workspaceId,
      agent.userId,
      await this.visibleProjects(agent),
    );
    const libraries = [];
    for (const row of rows) libraries.push(await this.summary(agent, row));
    return { libraries };
  }

  @Post("library.get")
  @AgentScope("read")
  async get(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.get"]))
    { libraryId, include, versionId }: Input<"library.get">,
  ) {
    const row = await this.libraries.get(
      libraryId,
      agent.userId,
      await this.visibleProjects(agent),
    );
    const summary = await this.summary(agent, row, include?.includes("changes"));
    return {
      ...summary,
      prefix: row.prefix,
      createdAt: row.createdAt,
      ...(versionId
        ? { versionChanges: await this.publish.versionChanges(libraryId, versionId, agent.userId) }
        : {}),
      ...(include?.includes("versions")
        ? { versions: await this.publish.versions(libraryId, agent.userId) }
        : {}),
    };
  }

  private async target(
    { userId, workspaceId }: McpCredential,
    { projectId, libraryId }: Input<"library.link">,
    action: "view" | "editProject" = "editProject",
  ) {
    const { project, role } = await this.projects.resolve(this.db, projectId, userId);
    if (project.workspaceId !== workspaceId || project.archivedAt || !can(role, action))
      throw new ForbiddenError();
    const resolved = await this.libraries.resolve(this.db, libraryId, userId);
    if (resolved.library.workspaceId !== workspaceId || !can(resolved.role, "view"))
      throw new ForbiddenError();
  }

  @Post("library.updates")
  @AgentScope("read")
  async updates(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.updates"])) input: Input<"library.updates">,
  ) {
    await this.target(agent, input, "view");
    const { projectId, libraryId } = input;
    const updates = await this.links.updates(projectId, agent.userId, libraryId);
    const usage = await this.links.usage(projectId, agent.userId, libraryId);
    return { updates, usage };
  }

  @Post("library.link")
  @AgentScope("write")
  async link(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.link"])) input: Input<"library.link">,
  ) {
    await this.target(agent, input);
    return this.links.link(input.projectId, agent.userId, input.libraryId, "agent");
  }

  @Post("library.pin")
  @AgentScope("write")
  async pin(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.pin"])) input: Input<"library.pin">,
  ) {
    await this.target(agent, input);
    return this.links.pin(input.projectId, agent.userId, input.libraryId, input.versionId, "agent");
  }

  @Post("library.unlink")
  @AgentScope("write")
  @SensitiveAgentAction(true)
  async unlink(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.unlink"])) input: Input<"library.unlink">,
  ) {
    await this.target(agent, input);
    await this.links.unlink(input.projectId, agent.userId, input.libraryId, "agent");
    return {};
  }

  @Post("library.acceptUpdate")
  @AgentScope("write")
  @SensitiveAgentAction(true)
  async accept(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.acceptUpdate"]))
    input: Input<"library.acceptUpdate">,
  ) {
    await this.target(agent, input);
    await this.links.accept(
      input.projectId,
      agent.userId,
      input.libraryId,
      input.componentId,
      "agent",
    );
    return {};
  }

  @Post("library.copy")
  @AgentScope("write")
  @SensitiveAgentAction(true)
  async copy(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["library.copy"])) input: Input<"library.copy">,
  ) {
    await this.target(agent, input);
    const { projectId, libraryId, versionId, options } = input;
    if (input.preview)
      return {
        copied: null,
        replacedInstances: 0,
        preview: await this.copies.preview(projectId, libraryId, versionId, agent.userId),
      };
    const { id, replacedInstances } = await this.copies.copy(
      projectId,
      libraryId,
      agent.userId,
      { ...options, versionId },
      "agent",
    );
    return { copied: id, replacedInstances };
  }
}
