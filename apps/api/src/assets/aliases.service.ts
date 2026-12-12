import { Inject, Injectable, Logger } from "@nestjs/common";
import { can } from "@virta/schema";
import { assetAliases, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { publishProjectEvent } from "@virta/schema/project-events";
import { and, asc, eq } from "drizzle-orm";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { AssetUrlsService } from "./asset-urls.service";
import type { Redis } from "ioredis";

export type AliasDto = { alias: string; assetId: string };

export type AliasPatch = { alias?: string; assetId?: string };

/**
 * Project asset aliases (09 · References): `asset://@logo` always means the asset the project's
 * alias `logo` points at, so replacing a file is uploading a new asset and repointing the alias.
 *
 * Everyone who can view the project resolves its aliases, and signing trusts an alias without
 * checking the target again (asset-urls.service.ts). An alias may therefore only point at an
 * asset the editor setting it could reference by id: same workspace, and the project's own, from
 * its library or a linked one, or one whose owner the editor can view.
 *
 * Changes to one project's aliases are serialized on the project row, so a name is never taken
 * twice. After each committed change a project event names the aliases involved; open editors
 * resolve them again.
 */
@Injectable()
export class AliasesService {
  private readonly logger = new Logger(AliasesService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AssetUrlsService) private readonly urls: AssetUrlsService,
  ) {}

  async list(projectId: string, userId: string): Promise<AliasDto[]> {
    const { project, role } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "view")) throw new ForbiddenError("No access to this project");
    return this.db
      .select({ alias: assetAliases.alias, assetId: assetAliases.assetId })
      .from(assetAliases)
      .where(eq(assetAliases.projectId, project.id))
      .orderBy(asc(assetAliases.alias));
  }

  async create(
    projectId: string,
    userId: string,
    input: AliasDto,
    replace = false,
  ): Promise<AliasDto> {
    const created = await this.db.transaction(async (tx) => {
      const project = await this.editable(tx, projectId, userId);
      const assetId = await this.target(tx, project, userId, input.assetId);
      const insert = tx.insert(assetAliases).values({ projectId, alias: input.alias, assetId });
      const [row] = await (
        replace
          ? insert.onConflictDoUpdate({
              target: [assetAliases.projectId, assetAliases.alias],
              set: { assetId },
            })
          : insert.onConflictDoNothing()
      ).returning({ alias: assetAliases.alias, assetId: assetAliases.assetId });
      if (!row) throw new ConflictError(`The alias "${input.alias}" is already in use`);
      return row;
    });
    await this.changed(projectId, [created.alias]);
    return created;
  }

  /** Renames (`alias`), repoints (`assetId`) or both at once. */
  async update(
    projectId: string,
    userId: string,
    alias: string,
    patch: AliasPatch,
  ): Promise<AliasDto> {
    const updated = await this.db.transaction(async (tx) => {
      const project = await this.editable(tx, projectId, userId);
      const assetId =
        patch.assetId === undefined
          ? undefined
          : await this.target(tx, project, userId, patch.assetId);
      const where = and(eq(assetAliases.projectId, projectId), eq(assetAliases.alias, alias));
      const [current] = await tx.select().from(assetAliases).where(where);
      if (!current) throw new NotFoundError(`No alias "${alias}" in this project`);
      const name = patch.alias ?? alias;
      if (name !== alias) {
        const [taken] = await tx
          .select({ alias: assetAliases.alias })
          .from(assetAliases)
          .where(and(eq(assetAliases.projectId, projectId), eq(assetAliases.alias, name)));
        if (taken) throw new ConflictError(`The alias "${name}" is already in use`);
      }
      const [row] = await tx
        .update(assetAliases)
        .set({ alias: name, assetId: assetId ?? current.assetId })
        .where(where)
        .returning({ alias: assetAliases.alias, assetId: assetAliases.assetId });
      if (!row) throw new NotFoundError(`No alias "${alias}" in this project`);
      return row;
    });
    await this.changed(projectId, [...new Set([alias, updated.alias])]);
    return updated;
  }

  async remove(projectId: string, userId: string, alias: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.editable(tx, projectId, userId);
      const deleted = await tx
        .delete(assetAliases)
        .where(and(eq(assetAliases.projectId, projectId), eq(assetAliases.alias, alias)))
        .returning({ alias: assetAliases.alias });
      if (deleted.length === 0) throw new NotFoundError(`No alias "${alias}" in this project`);
    });
    await this.changed(projectId, [alias]);
  }

  /**
   * Locks the project row for the rest of the transaction; the caller must be able to edit it.
   * Returns the project.
   */
  private async editable(tx: Pick<Db, "select">, projectId: string, userId: string) {
    const { project, role } = await this.projects.resolve(tx, projectId, userId, true);
    if (!can(role, "view")) throw new ForbiddenError("No access to this project");
    if (!can(role, "editProject")) throw new ForbiddenError("Edit rights on the project required");
    return project;
  }

  /**
   * The asset an alias of the project may point at (see the class comment); its canonical id.
   * Checked inside the transaction, with the project row locked, so the decision is the one
   * written.
   */
  private async target(
    tx: Pick<Db, "select">,
    project: { id: string; workspaceId: string },
    userId: string,
    assetId: string,
  ): Promise<string> {
    const row = await this.urls.usableAsset(project, assetId, userId, tx);
    // An id that does not exist answers like one the caller may not use: nothing to probe.
    if (row === null) throw new ForbiddenError("No access to this asset");
    if (row.status === "rejected") throw new NotFoundError("The asset was rejected");
    return row.id;
  }

  /**
   * Tells open editors to resolve these aliases again. The change is committed: a failed publish
   * is logged and swallowed, and editors still pick the new target up when their signed URL is
   * refreshed or the project is opened again.
   */
  private async changed(projectId: string, aliases: string[]): Promise<void> {
    try {
      await publishProjectEvent(this.redis, {
        projectId,
        event: { type: "asset_aliases", aliases },
      });
    } catch (error) {
      this.logger.warn(
        `Publishing an alias change failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
