import { Body, Controller, Inject, Post, UseGuards } from "@nestjs/common";
import { agentInputs, can, type PermissionAction } from "@virta/schema";
import { assets, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { GitSource, GitImportPatch } from "@virta/schema/git-import";
import { eq } from "drizzle-orm";
import { AliasesService } from "../assets/aliases.service";
import { AssetsService } from "../assets/assets.service";
import { UsagesService } from "../assets/usages.service";
import { AuditService } from "../audit/audit.service";
import { Public } from "../auth/public.decorator";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ComponentsService } from "../components/components.service";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { newGitImport } from "../imports/git-imports.controller";
import { GitImportsService } from "../imports/git-imports.service";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { AgentGuard, AgentScope, CurrentAgent } from "./agent.guard";
import type { McpCredential } from "@virta/schema/oauth";
import type { Redis } from "ioredis";
import type { z } from "zod";

type Input<K extends keyof typeof agentInputs> = z.output<(typeof agentInputs)[K]>;

@Public()
@UseGuards(AgentGuard)
@Controller("agent-api")
export class AgentProjectController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(ComponentsService) private readonly components: ComponentsService,
    @Inject(AssetsService) private readonly assetsService: AssetsService,
    @Inject(UsagesService) private readonly usages: UsagesService,
    @Inject(AliasesService) private readonly aliases: AliasesService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(GitImportsService) private readonly git: GitImportsService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  private async access(agent: McpCredential, id: string, action: PermissionAction) {
    const { project, role } = await this.projects.resolve(this.db, id, agent.userId);
    if (
      project.workspaceId !== agent.workspaceId ||
      !can(role, action) ||
      (action !== "view" && project.archivedAt)
    )
      throw new ForbiddenError();
  }
  private record(agent: McpCredential, target: string, projectId: string) {
    return this.audit.record({
      actorId: agent.userId,
      workspaceId: agent.workspaceId,
      actorKind: "agent",
      target,
      action: "agent.action",
      meta: { projectId },
    });
  }

  @Post("component.instances")
  @AgentScope("read")
  async instances(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["component.instances"]))
    { projectId, componentId }: Input<"component.instances">,
  ) {
    await this.access(agent, projectId, "view");
    if (componentId)
      return { instances: await this.components.locations(projectId, componentId, agent.userId) };
    return { counts: (await this.components.instanceCounts(projectId, agent.userId)).counts };
  }
  @Post("component.count")
  @AgentScope("write")
  async count(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["component.count"]))
    { projectId, componentId }: Input<"component.count">,
  ) {
    await this.access(agent, projectId, "editProject");
    return this.components.instances(projectId, componentId, agent.userId);
  }
  @Post("asset.usages")
  @AgentScope("read")
  async references(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["asset.usages"]))
    { projectId, assetId }: Input<"asset.usages">,
  ) {
    await this.access(agent, projectId, "view");
    const { usages } = await this.usages.usages(projectId, agent.userId, true);
    return { usages: assetId ? (usages[assetId] ?? []) : usages };
  }
  @Post("asset.delete")
  @AgentScope("write")
  async remove(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["asset.delete"]))
    { projectId, assetId, force }: Input<"asset.delete">,
  ) {
    await this.access(agent, projectId, "editProject");
    const [asset] = await this.db
      .select({
        projectId: assets.projectId,
        workspaceId: assets.workspaceId,
        libraryId: assets.libraryId,
      })
      .from(assets)
      .where(eq(assets.id, assetId));
    if (
      !asset ||
      asset.workspaceId !== agent.workspaceId ||
      (asset.projectId !== projectId && !asset.libraryId)
    )
      throw new NotFoundError("Asset not found");
    if (asset.libraryId)
      throw new ConflictError("Library assets are shared with other projects", {
        reason: "asset_shared",
      });
    const usages = (await this.usages.usages(projectId, agent.userId, true)).usages[assetId] ?? [];
    if (usages.length && !force) return { deleted: false, usages };
    await this.assetsService.remove(assetId, agent.userId);
    await this.record(agent, "asset.delete", projectId);
    return { deleted: true, usages };
  }
  @Post("asset.alias")
  @AgentScope("write")
  async alias(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["asset.alias"]))
    { projectId, alias, assetId }: Input<"asset.alias">,
  ) {
    await this.access(agent, projectId, "editProject");
    if (assetId) await this.aliases.create(projectId, agent.userId, { alias, assetId }, true);
    else await this.aliases.remove(projectId, agent.userId, alias);
    await this.record(agent, "asset.alias", projectId);
    return { alias, assetId };
  }
  @Post("import.git")
  @AgentScope("git")
  async gitImport(
    @CurrentAgent() agent: McpCredential,
    @Body(new ZodValidationPipe(agentInputs["import.git"])) input: Input<"import.git">,
  ) {
    const { projectId, op, id, private: isPrivate, build, ...fields } = input;
    const { userId } = agent;
    await this.access(agent, projectId, "connectGitAndTokens");
    if (!id) {
      const source = GitSource.parse({ ...fields, kind: "git", build: build ?? "none" });
      const row = await newGitImport(this.db, this.config, this.redis, projectId, userId, {
        ...source,
        private: isPrivate,
      });
      await this.git.enqueue(row, userId, "create", "agent");
      return { id: row.id, status: "queued" };
    }
    if (op === "remove") {
      await this.git.remove(projectId, id, userId, "agent");
      return { removed: true };
    }
    const row = await this.git.find(projectId, id);
    if (op === "status") return { id, status: row.status, commit: row.commit, log: row.log };
    const source =
      op === "update"
        ? { ...GitSource.parse(row.source), ...GitImportPatch.parse(fields) }
        : row.source;
    await this.git.enqueue({ ...row, source }, userId, "manual", "agent");
    return { id, status: "queued" };
  }
}
