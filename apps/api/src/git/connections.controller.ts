import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  Param,
  Post,
  Put,
  Query,
  Res,
  ServiceUnavailableException,
} from "@nestjs/common";
import { can } from "@virta/schema";
import {
  gitConnections as connections,
  exportJobs,
  gitImports,
  projects,
  type Db,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError, ValidationError } from "@virta/schema/errors";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { CurrentUser } from "../auth/current-user";
import { Public } from "../auth/public.decorator";
import { RateLimiter } from "../auth/rate-limiter";
import { generateToken, hashToken } from "../auth/tokens";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { GitImportsService, sourceRepos } from "../imports/git-imports.service";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { seal, verified } from "./crypto";
import { github, SaveSettings, grantKey, readGrant, Repo } from "./github-app";
import type { Response } from "express";
import type { Redis } from "ioredis";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const mergedPull = z.object({
  action: z.literal("closed"),
  installation: z.object({ id: z.number().int().positive() }),
  repository: z.object({ full_name: Repo }),
  pull_request: z.object({
    number: z.number().int().positive(),
    merged: z.literal(true),
    merge_commit_sha: sha,
    head: z.object({ ref: z.string().startsWith("virta/"), sha }),
    base: z.object({ ref: z.string() }),
  }),
});
const Push = z.object({
  repository: z.object({ full_name: Repo }),
  ref: z.string(),
  deleted: z.boolean().optional(),
});
const route = "projects/:id/git";
const Project = () => Param("id", new ZodValidationPipe(z.uuid()));
const State = z.string().min(32).max(128);
const Setup = z.object({ state: State, installation_id: z.string().regex(/^[1-9]\d{0,18}$/) });
const Callback = z.object({ state: State, code: z.string().min(1).max(2048) });
const Delivery = z.object({
  action: z.string(),
  installation: z.object({ id: z.number().int().positive() }),
  repositories_removed: z.array(z.object({ full_name: z.string() })).optional(),
});
const scoped = (id: string) =>
  and(eq(connections.projectId, id), eq(connections.provider, "github"));

const stateKey = (user: string, state: string) => "git:state:" + user + ":" + hashToken(state);

@Injectable()
export class GitConnections {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ProjectsService) private readonly projectsService: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}
  app() {
    const app = github(this.config);
    if (!app) throw new ConflictError("GitHub App is not configured");
    return app;
  }
  async check(id: string, user: string, workspace?: string) {
    const project = await this.projectsService.get(id, user);
    if (
      (workspace && project.workspaceId !== workspace) ||
      !can(project.role, "connectGitAndTokens")
    )
      throw new ForbiddenError();
    await this.limiter.hit({ key: "git:" + user, limit: 40, windowSeconds: 60 });
    return project;
  }
  async get(id: string, user: string, workspace?: string) {
    await this.check(id, user, workspace);
    const [row] = await this.db
      .select({
        repo: connections.repo,
        branch: connections.branch,
        pathPrefix: connections.pathPrefix,
        autoSync: connections.autoSync,
        exportProfile: connections.exportProfile,
      })
      .from(connections)
      .where(scoped(id));
    return { configured: !!github(this.config), connection: row ?? null };
  }
  private async grant(id: string, user: string) {
    const grant = await readGrant(this.app(), this.redis, id, user);
    if (!grant) throw new ForbiddenError();
    return grant;
  }
  async repositories(id: string, user: string, workspace?: string) {
    await this.check(id, user, workspace);
    const app = github(this.config);
    if (!app && workspace) return [];
    const grant = await readGrant(this.app(), this.redis, id, user);
    if (!grant) {
      if (workspace) return [];
      throw new ForbiddenError();
    }
    return (await this.app().repositories(grant.installation, grant.token)).map((repo) => ({
      repo: repo.full_name,
      branch: repo.default_branch,
    }));
  }
  async save(id: string, user: string, input: z.infer<typeof SaveSettings>, workspace?: string) {
    const { repo, branch, pathPrefix, exportProfile, autoSync } = input;
    const settings = { repo, branch, pathPrefix, exportProfile, autoSync };
    const project = await this.check(id, user, workspace);
    const app = this.app();
    const [existing] = await this.db
      .select({ id: connections.id, repo: connections.repo })
      .from(connections)
      .where(scoped(id));
    let credentials: { installationRef: string; createdBy: string } | undefined;
    if (existing?.repo !== settings.repo) {
      const grant = await this.grant(id, user);
      await app.issue(grant.installation, settings.repo, grant.token);
      credentials = {
        installationRef: grant.installation,
        createdBy: user,
      };
    }
    await this.db.transaction(async (tx) => {
      await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for("update");
      if (existing) {
        const rows = await tx
          .update(connections)
          .set({
            ...settings,
            ...credentials,
            credentialsEncrypted: null,
            lastSyncedSha: sql`case when ${connections.repo} = ${settings.repo} and ${connections.branch} = ${settings.branch} and ${connections.pathPrefix} = ${settings.pathPrefix} then ${connections.lastSyncedSha} else null end`,
          })
          .where(and(eq(connections.id, existing.id), eq(connections.repo, existing.repo)))
          .returning({ id: connections.id });
        if (!rows.length) throw new ConflictError();
      } else {
        if (
          !credentials ||
          (await tx.select({ id: connections.id }).from(connections).where(scoped(id))).length
        )
          throw new ConflictError();
        await tx
          .insert(connections)
          .values({ ...settings, ...credentials, projectId: id, provider: "github" });
      }
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId: user,
          actorKind: workspace ? "agent" : "user",
          target: id,
          action: "git.connect",
          meta: { operation: existing ? "update" : "create", ...settings },
        },
        tx,
      );
    });
    await this.redis.del(grantKey(id, user));
    return settings;
  }
  async disconnect(id: string, user: string, workspace?: string) {
    const project = await this.check(id, user, workspace);
    await this.db.transaction(async (tx) => {
      const rows = await tx.delete(connections).where(scoped(id)).returning({ id: connections.id });
      if (rows.length)
        await this.audit.record(
          {
            workspaceId: project.workspaceId,
            actorId: user,
            actorKind: workspace ? "agent" : "user",
            target: id,
            action: "git.disconnect",
          },
          tx,
        );
    });
    await this.redis.del(grantKey(id, user));
  }
}

@Controller()
export class ConnectionsController {
  constructor(
    @Inject(GitImportsService) private readonly imports: GitImportsService,
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(GitConnections) private readonly settings: GitConnections,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}
  @Get(route)
  @Header("Cache-Control", "no-store")
  get(@Project() id: string, @CurrentUser() user: string) {
    return this.settings.get(id, user);
  }
  @Post(route + "/install")
  @Header("Cache-Control", "no-store")
  async start(@Project() id: string, @CurrentUser() user: string) {
    await this.settings.check(id, user);
    const app = this.settings.app(),
      state = generateToken();
    await this.redis.del(grantKey(id, user));
    await this.redis.set(stateKey(user, state), id, "EX", this.config.OAUTH_STATE_TTL_SECONDS);
    return { url: app.install(state) };
  }
  @Get("git/github/setup")
  async setup(
    @Query(new ZodValidationPipe(Setup)) query: z.infer<typeof Setup>,
    @CurrentUser() user: string,
    @Res() response: Response,
  ) {
    const id = await this.redis.getdel(stateKey(user, query.state));
    if (!id || !z.uuid().safeParse(id).success) throw new ForbiddenError();
    await this.settings.check(id, user);
    const state = generateToken(),
      verifier = generateToken();
    await this.redis.set(
      stateKey(user, state),
      JSON.stringify({ id, verifier, installation: query.installation_id }),
      "EX",
      this.config.OAUTH_STATE_TTL_SECONDS,
    );
    response.redirect(this.settings.app().oauth(state, verifier));
  }
  @Get("git/github/callback")
  @Header("Cache-Control", "no-store")
  @Header("Referrer-Policy", "no-referrer")
  @Header("Content-Type", "text/html")
  async callback(
    @Query(new ZodValidationPipe(Callback)) query: z.infer<typeof Callback>,
    @CurrentUser() user: string,
  ) {
    const raw = await this.redis.getdel(stateKey(user, query.state));
    if (!raw?.startsWith("{")) throw new ForbiddenError();
    const { id, installation, verifier } = z
      .object({ id: z.uuid(), installation: z.string(), verifier: State })
      .parse(JSON.parse(raw));
    await this.settings.check(id, user);
    const app = this.settings.app(),
      token = await app.authorize(query.code, verifier);
    const key = grantKey(id, user);
    await this.redis.set(
      key,
      seal(app.key, key, { installation, token }).toString("base64"),
      "EX",
      this.config.OAUTH_STATE_TTL_SECONDS,
    );
    return "<!doctype html><script>window.close()</script>";
  }
  @Get(route + "/repositories")
  @Header("Cache-Control", "no-store")
  repositories(@Project() id: string, @CurrentUser() user: string) {
    return this.settings.repositories(id, user);
  }
  @Put(route)
  save(
    @Project() id: string,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(SaveSettings)) input: z.infer<typeof SaveSettings>,
  ) {
    return this.settings.save(id, user, input);
  }
  @Delete(route)
  @HttpCode(204)
  disconnect(@Project() id: string, @CurrentUser() user: string) {
    return this.settings.disconnect(id, user);
  }
  @Public()
  @Post("git/github/webhook")
  @HttpCode(204)
  async webhook(
    @Body() raw: unknown,
    @Headers("x-hub-signature-256") signature?: string,
    @Headers("x-github-event") event?: string,
    @Headers("x-github-delivery") delivery?: string,
  ) {
    const app = github(this.config);
    if (!app) throw new ServiceUnavailableException();
    if (!Buffer.isBuffer(raw) || !verified(app.webhook, raw, signature)) throw new ForbiddenError();
    const id = z.uuid().safeParse(delivery);
    if (!id.success) throw new ValidationError([]);
    const key = "git:delivery:" + id.data.toLowerCase();
    const recorded = await this.redis.set(key, "1", "EX", 86400, "NX");
    if (!recorded) return;
    try {
      await this.handle(raw, event);
    } catch (error) {
      // A failed delivery must stay retryable through GitHub's redelivery.
      await this.redis.del(key);
      throw error;
    }
  }

  private async handle(raw: Buffer, event?: string) {
    if (
      event !== "pull_request" &&
      event !== "push" &&
      event !== "installation" &&
      event !== "installation_repositories"
    )
      return;
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new ValidationError([]);
    }
    if (event === "pull_request") {
      const parsed = mergedPull.safeParse(payload);
      if (!parsed.success) return;
      const { installation, repository, pull_request: pr } = parsed.data;
      const repo = repository.full_name;
      const scope = and(
        eq(connections.provider, "github"),
        eq(connections.installationRef, String(installation.id)),
        eq(connections.repo, repo),
        eq(connections.branch, pr.base.ref),
      );
      const [match] = await this.db
        .select({
          id: connections.id,
          path: connections.pathPrefix,
          last: connections.lastSyncedSha,
        })
        .from(connections)
        .innerJoin(
          exportJobs,
          and(
            eq(exportJobs.projectId, connections.projectId),
            eq(exportJobs.status, "succeeded"),
            eq(exportJobs.target, "git"),
            sql`${exportJobs.gitSync}->>'connectionId' = ${connections.id}::text`,
            sql`${exportJobs.gitSync}->>'pathPrefix' = ${connections.pathPrefix}`,
            sql`${exportJobs.gitSync} @> ${JSON.stringify({ repo, branch: pr.base.ref, pullRequest: true, number: pr.number, sha: pr.head.sha })}::jsonb`,
          ),
        )
        .where(scope);
      if (!match) return;
      const lastSyncedSha = await this.settings
        .app()
        .folderCommit(String(installation.id), repo, pr.merge_commit_sha, match.path, match.last);
      if (!lastSyncedSha) return;
      await this.db
        .update(connections)
        .set({ lastSyncedSha })
        .where(
          and(
            scope,
            eq(connections.id, match.id),
            eq(connections.pathPrefix, match.path),
            sql`${connections.lastSyncedSha} is not distinct from ${match.last}`,
          ),
        );
      return;
    }
    if (event === "push") {
      const push = Push.safeParse(payload);
      if (!push.success) throw new ValidationError([]);
      if (!push.data.deleted)
        await this.imports.push(push.data.repository.full_name, push.data.ref);
      return;
    }
    const parsed = Delivery.safeParse(payload);
    if (!parsed.success) throw new ValidationError([]);
    const { action, installation, repositories_removed: removed } = parsed.data;
    const repos = removed?.map((repo) => repo.full_name) ?? [];
    if (
      !(event === "installation" && ["deleted", "suspend"].includes(action)) &&
      !(event === "installation_repositories" && action === "removed" && repos.length)
    )
      return;
    await this.db.transaction(async (tx) => {
      await tx
        .update(gitImports)
        .set({ disconnected: true, status: "failed", log: "GitHub installation disconnected" })
        .where(
          and(
            eq(gitImports.installationRef, String(installation.id)),
            event === "installation_repositories" ? sourceRepos(repos) : undefined,
          ),
        );
      const rows = await tx
        .delete(connections)
        .where(
          and(
            eq(connections.provider, "github"),
            eq(connections.installationRef, String(installation.id)),
            event === "installation_repositories" ? inArray(connections.repo, repos) : undefined,
          ),
        )
        .returning({ id: connections.projectId });
      for (const row of rows) {
        const [project] = await tx
          .select({ workspaceId: projects.workspaceId })
          .from(projects)
          .where(eq(projects.id, row.id));
        if (project)
          await this.audit.record(
            {
              workspaceId: project.workspaceId,
              actorId: null,
              actorKind: "user",
              target: row.id,
              action: "git.disconnect",
              meta: { source: "github", action },
            },
            tx,
          );
      }
    });
  }
}
