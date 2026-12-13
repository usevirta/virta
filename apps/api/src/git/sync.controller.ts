import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post } from "@nestjs/common";
import { can } from "@virta/schema";
import {
  auditLog,
  exportJobs,
  gitConnections,
  projectVersions,
  users,
  type Db,
} from "@virta/schema/db";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@virta/schema/errors";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { CurrentUser } from "../auth/current-user";
import { RateLimiter } from "../auth/rate-limiter";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DB } from "../db/db.module";
import { ExportService } from "../exports/export.service";
import { Settings } from "./github-app";

const uuid = new ZodValidationPipe(z.uuid());
export const SyncRequest = z
  .strictObject({
    confirmRoot: z.boolean().optional(),
    message: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((value) => !value.includes("\0"))
      .optional(),
    versionId: z.uuid().optional(),
    expected: Settings.optional(),
    pullRequest: z.boolean().default(false),
  })
  .refine((input) => !!input.message || !!input.versionId);

async function connectionFor(db: Db, service: ExportService, projectId: string, user: string) {
  const { role, project } = await service.access(projectId, user);
  if (!can(role, "connectGitAndTokens")) throw new ForbiddenError();
  const [row] = await db
    .select()
    .from(gitConnections)
    .where(and(eq(gitConnections.projectId, projectId), eq(gitConnections.provider, "github")));
  if (!row?.installationRef) throw new ConflictError("Git connection unavailable");
  return { connection: row, project };
}

export async function enqueueSync(
  db: Db,
  service: ExportService,
  projectId: string,
  user: string,
  body: z.infer<typeof SyncRequest>,
  actorKind: "user" | "agent" = "user",
) {
  const {
    connection: { id, repo, branch, pathPrefix, exportProfile },
  } = await connectionFor(db, service, projectId, user);
  if (!pathPrefix && !body.confirmRoot) throw new ValidationError([]);
  const expected = body.expected;
  if (
    expected &&
    (expected.repo !== repo ||
      expected.branch !== branch ||
      expected.pathPrefix !== pathPrefix ||
      expected.exportProfile !== exportProfile)
  )
    throw new ConflictError("Git destination changed");
  let message = body.message;
  if (!message && body.versionId) {
    const [version] = await db
      .select({ name: projectVersions.name })
      .from(projectVersions)
      .where(and(eq(projectVersions.projectId, projectId), eq(projectVersions.id, body.versionId)));
    if (!version) throw new NotFoundError();
    message = version.name?.trim();
  }
  if (!message) throw new ValidationError([]);
  return service.enqueue(
    projectId,
    user,
    {
      profile: exportProfile,
      target: "git",
      options: { assetMode: "local" },
      versionId: body.versionId ?? null,
      gitSync: {
        connectionId: id,
        repo,
        branch,
        pathPrefix,
        actorId: user,
        message,
        pullRequest: body.pullRequest,
      },
    },
    actorKind,
  );
}

@Controller("projects/:id/git/sync")
export class SyncController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ExportService) private readonly exports: ExportService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}
  @Post()
  @HttpCode(202)
  async create(
    @Param("id", uuid) projectId: string,
    @CurrentUser() user: string,
    @Body(new ZodValidationPipe(SyncRequest)) body: z.infer<typeof SyncRequest>,
  ) {
    return enqueueSync(this.db, this.exports, projectId, user, body);
  }
  @Get()
  @Header("Cache-Control", "private, no-store")
  async history(@Param("id", uuid) projectId: string, @CurrentUser() user: string) {
    await this.limiter.hit({ key: "git-history:" + user, limit: 90, windowSeconds: 60 });
    const { connection, project } = await connectionFor(this.db, this.exports, projectId, user);
    const [actor] = await this.db
      .select({ name: users.name })
      .from(users)
      .where(eq(users.id, user));
    const destination = {
      connectionId: connection.id,
      repo: connection.repo,
      branch: connection.branch,
      pathPrefix: connection.pathPrefix,
    };
    const jobs = await this.db
      .select({ job: exportJobs, author: users.name, actorKind: auditLog.actorKind })
      .from(exportJobs)
      .leftJoin(
        auditLog,
        and(
          eq(auditLog.workspaceId, project.workspaceId),
          eq(auditLog.action, "git.sync"),
          sql`${auditLog.target} = ${exportJobs.id}::text`,
        ),
      )
      .leftJoin(users, sql`${users.id} = (${exportJobs.gitSync}->>'actorId')::uuid`)
      .where(
        and(
          eq(exportJobs.projectId, projectId),
          eq(exportJobs.target, "git"),
          sql`${exportJobs.gitSync} @> ${JSON.stringify(destination)}::jsonb`,
        ),
      )
      .orderBy(desc(exportJobs.createdAt))
      .limit(20);
    return {
      author: actor?.name,
      history: jobs.flatMap(
        ({
          job: { id, createdAt, status, gitSync: sync, log, resultRef, profile },
          author,
          actorKind,
        }) =>
          sync
            ? [
                {
                  id,
                  author,
                  actorKind,
                  profile,
                  createdAt,
                  status,
                  message: sync.message,
                  sha: sync.sha,
                  number: sync.number,
                  url: resultRef,
                  proposePullRequest: log.endsWith("external_changes"),
                },
              ]
            : [],
      ),
    };
  }
}
