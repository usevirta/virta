import { randomUUID } from "node:crypto";
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { newId } from "@virta/schema";
import { gitConnections, gitImports, type Db } from "@virta/schema/db";
import { ForbiddenError } from "@virta/schema/errors";
import { GitSource, GitImportPatch, repoName } from "@virta/schema/git-import";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { github, readGrant } from "../git/github-app";
import { REDIS } from "../redis/redis.module";
import { GitImportsService } from "./git-imports.service";
import type { Redis } from "ioredis";

const uuid = new ZodValidationPipe(z.uuid());
export const CreateGitImport = GitSource.extend({ private: z.boolean().optional() });
export async function newGitImport(
  db: Db,
  config: Config,
  redis: Redis,
  projectId: string,
  userId: string,
  input: z.infer<typeof CreateGitImport>,
) {
  async function installation(projectId: string, userId: string, repo: string) {
    const app = github(config);
    if (!app || app.web !== "https://github.com") throw new ForbiddenError();
    const grant = await readGrant(app, redis, projectId, userId);
    if (grant) {
      const repos = await app.repositories(grant.installation, grant.token, { contents: "read" });
      if (!repos.some((r) => r.full_name.toLowerCase() === repo.toLowerCase()))
        throw new ForbiddenError();
      return grant.installation;
    }
    // A saved connection already passed the repository check at setup.
    const [saved] = await db
      .select()
      .from(gitConnections)
      .where(
        and(
          eq(gitConnections.projectId, projectId),
          eq(gitConnections.provider, "github"),
          eq(sql`lower(${gitConnections.repo})`, repo.toLowerCase()),
        ),
      );
    if (!saved?.installationRef) throw new ForbiddenError();
    return saved.installationRef;
  }
  const { private: isPrivate, ...source } = input;
  const id = randomUUID();

  return {
    id,
    projectId,
    createdBy: userId,
    source,
    installationRef: isPrivate
      ? await installation(projectId, userId, repoName(source.repo))
      : null,
    disconnected: false,
    publishedSource: null,
    importId: newId(),
    esmId: newId(),
    cssId: newId(),
    runId: id,
    status: "queued" as const,
    log: "",
    commit: null,
    esmAssetId: null,
    cssAssetId: null,
  };
}
@Controller("projects/:projectId/git-imports")
export class GitImportsController {
  constructor(
    @Inject(GitImportsService) private readonly imports: GitImportsService,
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}
  @Post()
  @Header("Cache-Control", "no-store")
  async create(
    @Param("projectId", uuid) projectId: string,
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(CreateGitImport)) input: z.infer<typeof CreateGitImport>,
  ) {
    await this.imports.access(projectId, userId);
    return this.imports.enqueue(
      await newGitImport(this.db, this.config, this.redis, projectId, userId, input),
      userId,
      "create",
    );
  }

  /** The document stores the published source, not the build id or pending imports. */
  @Get()
  @Header("Cache-Control", "no-store")
  async list(@Param("projectId", uuid) projectId: string, @CurrentUser() userId: string) {
    await this.imports.access(projectId, userId);
    return this.db
      .select({ id: gitImports.id, source: gitImports.source })
      .from(gitImports)
      .where(and(eq(gitImports.projectId, projectId), eq(gitImports.disconnected, false)))
      .orderBy(gitImports.id);
  }

  @Get(":id")
  @Header("Cache-Control", "no-store")
  async status(
    @Param("projectId", uuid) projectId: string,
    @Param("id", uuid) id: string,
    @CurrentUser() userId: string,
  ) {
    await this.imports.access(projectId, userId);
    const {
      disconnected,
      source,
      importId,
      esmId,
      cssId,
      runId,
      status,
      log,
      commit,
      esmAssetId,
      cssAssetId,
    } = await this.imports.find(projectId, id);
    return {
      id,
      disconnected,
      source,
      importId,
      esmId,
      cssId,
      runId,
      status,
      log,
      commit,
      esmAssetId,
      cssAssetId,
    };
  }

  @Post(":id/rebuild")
  @HttpCode(202)
  async rebuild(
    @Param("projectId", uuid) projectId: string,
    @Param("id", uuid) id: string,
    @CurrentUser() userId: string,
  ) {
    await this.imports.access(projectId, userId);
    return this.imports.enqueue(await this.imports.find(projectId, id), userId, "manual");
  }

  @Patch(":id")
  @HttpCode(202)
  async patch(
    @Param("projectId", uuid) projectId: string,
    @Param("id", uuid) id: string,
    @CurrentUser() userId: string,
    @Body(new ZodValidationPipe(GitImportPatch)) patch: z.infer<typeof GitImportPatch>,
  ) {
    await this.imports.access(projectId, userId);
    const row = await this.imports.find(projectId, id);
    return this.imports.enqueue(
      { ...row, source: { ...GitSource.parse(row.source), ...patch } },
      userId,
      "manual",
    );
  }
  @Delete(":id")
  @HttpCode(204)
  async remove(
    @Param("projectId", uuid) projectId: string,
    @Param("id", uuid) id: string,
    @CurrentUser() userId: string,
  ) {
    await this.imports.remove(projectId, id, userId);
  }
}
