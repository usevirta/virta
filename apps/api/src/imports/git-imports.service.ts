import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { can, ExternalImport, ImportId, projectDoc, transact } from "@virta/schema";
import {
  gitImports,
  projects,
  type Db,
  lockDocUpdates,
  loadDocState,
  applyStoredDoc,
  docUpdates,
  storedBytes,
  MAX_SOURCE_DOC_BYTES,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { GitSource, repoName } from "@virta/schema/git-import";
import { QUEUE_NAMES, type GitBuildPayload } from "@virta/schema/queues";
import { Queue } from "bullmq";
import { and, eq, count, sql, inArray } from "drizzle-orm";
import * as Y from "yjs";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import type { Redis } from "ioredis";

type Row = typeof gitImports.$inferSelect;
// Leave replacements made in the imports panel alone.
export function removePublishedImports(
  doc: Y.Doc,
  row: Pick<Row, "importId" | "esmId" | "cssId" | "publishedSource" | "esmAssetId" | "cssAssetId">,
) {
  const { imports } = projectDoc(doc);
  const source = GitSource.parse(row.publishedSource);
  transact(doc, "system", () => {
    const id = ImportId.parse(row.importId);
    const current = ExternalImport.safeParse(imports.get(id)).data;
    if (
      current?.kind === "git" &&
      current.repo === source.repo &&
      current.ref === source.ref &&
      current.entry === source.entry &&
      current.build === source.build
    )
      imports.delete(id, "system");
    for (const [kind, key, assetId] of [
      ["esm", row.esmId, row.esmAssetId],
      ["css", row.cssId, row.cssAssetId],
    ] as const) {
      const pinId = ImportId.parse(key);
      const pin = ExternalImport.safeParse(imports.get(pinId)).data;
      if (pin?.kind === kind && pin.assetId === assetId) imports.delete(pinId, "system");
    }
  });
}

export function sourceRepos(repos: string[]) {
  return inArray(
    sql`lower(${gitImports.source}->>'repo')`,
    repos.flatMap((repo) => {
      const url = "https://github.com/" + repo.toLowerCase();
      return [url, url + ".git"];
    }),
  );
}
function matchesPush(source: unknown, repo: string, ref: string) {
  const parsed = GitSource.safeParse(source);
  if (!parsed.success) return false;
  const git = parsed.data;
  return (
    repoName(git.repo).toLowerCase() === repo.toLowerCase() &&
    (git.ref.startsWith("refs/") ? git.ref : "refs/heads/" + git.ref) === ref
  );
}
@Injectable()
export class GitImportsService {
  private readonly logger = new Logger(GitImportsService.name);
  private queue?: Queue<GitBuildPayload>;
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async onApplicationShutdown() {
    await this.queue?.close();
  }

  async access(projectId: string, userId: string) {
    const project = await this.projects.get(projectId, userId);
    if (!can(project.role, "connectGitAndTokens") || project.archivedAt) throw new ForbiddenError();
    return project;
  }

  async find(projectId: string, id: string) {
    const [row] = await this.db
      .select()
      .from(gitImports)
      .where(and(eq(gitImports.projectId, projectId), eq(gitImports.id, id)));
    if (!row) throw new NotFoundError("Git import not found");
    return row;
  }

  async enqueue(
    row: Row,
    actorId: string,
    trigger: "create" | "manual" | "webhook",
    actorKind: "user" | "agent" = "user",
  ) {
    const { workspaceId } = await this.access(row.projectId, actorId);
    await this.limiter.hit({
      key: trigger === "webhook" ? "git-hook:" + row.id : "git-build:" + workspaceId,
      limit: 12,
      windowSeconds: 60,
    });
    const { id } = row;
    const runId = randomUUID();
    await this.db.transaction(async (tx) => {
      if (trigger === "create") {
        await tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, row.projectId))
          .for("update");
        const [total] = await tx
          .select({ n: count() })
          .from(gitImports)
          .where(eq(gitImports.projectId, row.projectId));
        if (total && total.n >= 20)
          throw new ConflictError("Maximum of 20 Git imports per project");
        await tx.insert(gitImports).values({ ...row, runId });
      } else {
        const updated = await tx
          .update(gitImports)
          .set({ runId, source: row.source, status: "queued", log: "" })
          .where(
            and(
              eq(gitImports.id, id),
              eq(gitImports.runId, row.runId),
              eq(gitImports.disconnected, false),
            ),
          )
          .returning({ id: gitImports.id });
        if (!updated.length) throw new ConflictError("Git import changed or disconnected");
      }
      await this.audit.record(
        {
          workspaceId,
          actorId,
          actorKind,
          action: trigger === "create" ? "git.connect" : "git.sync",
          target: row.projectId,
          meta: { id, runId, trigger },
        },
        tx,
      );
    });
    try {
      if (!this.queue) {
        this.queue = new Queue<GitBuildPayload>(QUEUE_NAMES.gitImportBuild, {
          connection: this.redis,
        });
        this.queue.on("error", () => undefined);
      }
      await this.queue.add(
        "build",
        { id, runId, actorId, actorKind },
        { jobId: runId, removeOnComplete: true, removeOnFail: 100 },
      );
    } catch (error) {
      await this.db
        .update(gitImports)
        .set({ status: "failed", log: "Queue unavailable" })
        .where(
          and(eq(gitImports.id, id), eq(gitImports.runId, runId), eq(gitImports.status, "queued")),
        );
      throw error;
    }
    return { id, runId };
  }

  async push(repo: string, ref: string) {
    const rows = await this.db
      .select()
      .from(gitImports)
      .where(and(eq(gitImports.disconnected, false), sourceRepos([repo])));
    for (const row of rows) {
      if (!matchesPush(row.source, repo, ref)) continue;
      try {
        await this.enqueue(row, row.createdBy, "webhook");
      } catch {
        this.logger.warn(`Failed to enqueue Git import ${row.id} for push`);
      }
    }
  }
  async remove(
    projectId: string,
    id: string,
    userId: string,
    actorKind: "user" | "agent" = "user",
  ) {
    const { workspaceId, rootDocId } = await this.access(projectId, userId);
    await this.db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(gitImports)
        .where(and(eq(gitImports.projectId, projectId), eq(gitImports.id, id)))
        .returning();
      if (!removed) throw new NotFoundError("Git import not found");
      if (removed.commit) {
        await lockDocUpdates(tx, rootDocId);
        if ((await storedBytes(tx, rootDocId)) > MAX_SOURCE_DOC_BYTES)
          throw new ConflictError("Project too large");
        const state = await loadDocState(tx, rootDocId);
        if (!state) throw new ConflictError("Project document unavailable");
        const doc = new Y.Doc();
        applyStoredDoc(doc, state);
        const before = Y.encodeStateVector(doc);
        removePublishedImports(doc, removed);
        await tx.insert(docUpdates).values({
          docId: rootDocId,
          actorKind,
          actorId: userId,
          update: Buffer.from(Y.encodeStateAsUpdate(doc, before)),
        });
        await tx.execute(sql`select pg_notify('virta_library_copy', ${rootDocId})`);
      }
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind,
          action: "git.disconnect",
          target: projectId,
          meta: { id },
        },
        tx,
      );
    });
  }
}
