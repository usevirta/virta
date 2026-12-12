import { Inject, Injectable, PayloadTooLargeException } from "@nestjs/common";
import { can } from "@virta/schema";
import {
  projectVersions as versions,
  listProjectVersions,
  type VersionQuery,
  loadDocState,
  type Db,
} from "@virta/schema/db";
import { ProjectVersions } from "@virta/schema/db/project-versions";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, eq } from "drizzle-orm";
import { Subject } from "rxjs";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { DocFlushService } from "../collab/doc-flush.service";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { versionDifferences } from "./version-differences";

type VersionInput = { name: string; description?: string | undefined };
export type { VersionQuery } from "@virta/schema/db";
@Injectable()
export class VersionsService {
  private readonly snapshots: ProjectVersions;
  private readonly created = new Subject<{
    projectId: string;
    versionId: string;
    actorId: string;
    name: string;
    actorKind: "user" | "agent";
  }>();
  readonly namedVersionCreated = this.created.asObservable();

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(DocFlushService) private readonly flush: DocFlushService,
  ) {
    this.snapshots = new ProjectVersions(db, (id) => flush.flush(id));
  }

  async editable(projectId: string, userId: string, executor: Pick<Db, "select"> = this.db) {
    const { role, project } = await this.projects.resolve(executor, projectId, userId);
    if (!can(role, "editProject")) throw new ForbiddenError("Editing permission required");
    return project.workspaceId;
  }

  async create(
    projectId: string,
    userId: string,
    input: VersionInput,
    actorKind: "agent" | "user" = "user",
  ) {
    await this.editable(projectId, userId);
    await this.limiter.hit({
      key: `version-create:${userId}:${projectId}`,
      limit: 20,
      windowSeconds: 60,
    });
    const row = await this.snapshots.captureProjectVersion(
      projectId,
      "named",
      input.name,
      input.description,
      userId,
      async (id, tx) => {
        const workspaceId = await this.editable(projectId, userId, tx);
        await this.audit.record(
          {
            workspaceId,
            actorId: userId,
            actorKind,
            action: "version.create",
            target: id,
            meta: { projectId },
          },
          tx,
        );
      },
    );
    if (!row) throw new Error("Named capture produced no version");
    this.created.next({
      projectId,
      versionId: row.id,
      actorId: userId,
      name: input.name,
      actorKind,
    });
    return { id: row.id };
  }

  async change(
    projectId: string,
    id: string,
    userId: string,
    input?: { name?: string | undefined; description?: string | null | undefined },
    actorKind: "agent" | "user" = "user",
  ) {
    return this.db.transaction(async (tx) => {
      const workspaceId = await this.editable(projectId, userId, tx);
      const where = and(
        eq(versions.projectId, projectId),
        eq(versions.id, id),
        eq(versions.kind, "named"),
      );
      const rows = await (
        input
          ? tx
              .update(versions)
              .set({
                ...(input.name === undefined ? {} : { name: input.name }),
                ...(input.description === undefined ? {} : { description: input.description }),
              })
              .where(where)
          : tx.delete(versions).where(where)
      ).returning();
      const row = rows[0];
      if (!row) throw new NotFoundError("Named version not found");
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind,
          action: input ? "version.rename" : "version.delete",
          target: id,
          meta: { projectId },
        },
        tx,
      );
      return {
        id: row.id,
        kind: row.kind,
        name: row.name,
        description: row.description,
        createdAt: row.createdAt,
      };
    });
  }

  async list(projectId: string, userId: string, { kind, limit, cursor }: VersionQuery) {
    await this.projects.resolve(this.db, projectId, userId);
    return listProjectVersions(this.db, projectId, { kind, limit, cursor });
  }

  async state(projectId: string, id: string, userId: string) {
    await this.projects.resolve(this.db, projectId, userId);
    await this.limiter.hit({ key: "version-state:" + userId, limit: 30, windowSeconds: 60 });
    const snapshot = await this.snapshots.loadProjectVersion(projectId, id, 24 * 1024 * 1024);
    if (!snapshot) throw new PayloadTooLargeException("Version exceeds preview limit");
    const { root, sources } = snapshot;
    const differences = await versionDifferences(async (docId) => {
      await this.flush.flush(docId);
      return loadDocState(this.db, docId);
    }, snapshot);
    const response = {
      differences,
      root: { id: root.docId, state: Buffer.from(root.state).toString("base64") },
      sources: Object.fromEntries(
        [...sources].map(([key, state]) => [key, Buffer.from(state).toString("base64")]),
      ),
    };
    if (Buffer.byteLength(JSON.stringify(response)) > 32 * 1024 * 1024)
      throw new PayloadTooLargeException("Version exceeds preview limit");
    return response;
  }
}
