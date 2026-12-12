import { Inject, Injectable } from "@nestjs/common";
import { can } from "@virta/schema";
import {
  projectAssetReferences,
  assetAliases,
  assets,
  libraries,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import { ForbiddenError } from "@virta/schema/errors";
import { signAssetUrl } from "@virta/schema/signing";
import { and, eq, inArray } from "drizzle-orm";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { currentShare } from "../share-links/share-context";
import { AssetsService } from "./assets.service";
import type { AssetVariant } from "@virta/schema/storage/keys";

/** Signed URLs are only handed out for whole hours, so repeated requests get identical URLs. */
const EXPIRY_GRANULARITY_SECONDS = 60 * 60;

export type AssetUrlsInput = { ids: string[]; aliases: string[]; variant?: AssetVariant };

/**
 * One requested reference. `ready`: `url` serves it until `expiresAt`. `pending`: the asset exists
 * but is not servable yet (an SVG being sanitized); ask again later. `not_found`: no such
 * project alias, or an asset that was rejected. `forbidden`: an id that does not exist or that
 * belongs to another workspace, or to a project or library the caller cannot view.
 */
export type AssetUrlEntry =
  | { status: "ready"; assetId: string; mime: string; url: string; expiresAt: string }
  | { status: "pending"; assetId: string }
  | { status: "not_found" }
  | { status: "forbidden" };

export type AssetUrlsDto = {
  ids: Record<string, AssetUrlEntry>;
  aliases: Record<string, AssetUrlEntry>;
};

type Candidate = {
  id: string;
  workspaceId: string;
  projectId: string | null;
  libraryId: string | null;
  libraryProjectId: string | null;
  /** This project links the asset's library (`project_library_links`). */
  linked: string | null;
  copied: string | null;
  mime: string;
  status: "pending" | "ready" | "rejected";
};

/**
 * Render origin URLs for the assets a project's frames reference (09 · Storage, 03 · Rendering).
 * URLs are signed for the project's workspace, which the render origin checks against the asset
 * row, so a URL never serves an asset of another workspace. Within the workspace an asset is
 * signed when it is this project's, comes from this project's library or a workspace library the
 * project links, is named by one of the project's aliases, or the caller can view its owner.
 */
@Injectable()
export class AssetUrlsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AssetsService) private readonly assets: AssetsService,
  ) {}

  async sign(projectId: string, userId: string, input: AssetUrlsInput): Promise<AssetUrlsDto> {
    const { project, role } = await this.projects.resolve(this.db, projectId, userId);
    if (!can(role, "view")) throw new ForbiddenError("No access to this project");

    const aliasRows =
      input.aliases.length === 0
        ? []
        : await this.db
            .select({ alias: assetAliases.alias, assetId: assetAliases.assetId })
            .from(assetAliases)
            .where(
              and(
                eq(assetAliases.projectId, project.id),
                inArray(assetAliases.alias, input.aliases),
              ),
            );
    const aliased = new Map(aliasRows.map((row) => [row.alias, row.assetId]));
    // Ids are case-insensitive: looked up in the lowercase form Postgres returns them in.
    const wanted = [...new Set([...input.ids.map((id) => id.toLowerCase()), ...aliased.values()])];
    const rows = await this.candidates(project.id, wanted);
    const byId = new Map(rows.map((row) => [row.id, row]));

    const now = Date.now();
    const exp = this.expiry(now);
    const entry = async (
      assetId: string | undefined,
      viaAlias: boolean,
    ): Promise<AssetUrlEntry> => {
      const row = assetId === undefined ? undefined : byId.get(assetId.toLowerCase());
      // A direct id that does not exist answers like one the caller may not use, so ids of other
      // workspaces cannot be probed; an alias is the project's own name and can be missing.
      if (!row) return { status: viaAlias ? "not_found" : "forbidden" };
      if (row.workspaceId !== project.workspaceId) return { status: "forbidden" };
      if (!viaAlias && !(await this.usable(row, project, userId))) return { status: "forbidden" };
      if (row.status === "rejected") return { status: "not_found" };
      if (row.status === "pending") return { status: "pending", assetId: row.id };
      return {
        status: "ready",
        assetId: row.id,
        mime: row.mime,
        url: signAssetUrl({
          baseUrl: this.config.RENDER_ORIGIN_URL,
          assetId: row.id,
          workspaceId: project.workspaceId,
          key: {
            kid: this.config.RENDER_SIGNING_KEY_ID,
            secret: this.config.RENDER_SIGNING_SECRET,
          },
          ttlSeconds: exp - Math.floor(now / 1000),
          now,
          ...(input.variant ? { variant: input.variant } : {}),
        }),
        expiresAt: new Date(exp * 1000).toISOString(),
      };
    };

    // Built from entries: a reference named `__proto__` stays an ordinary key.
    const ids: [string, AssetUrlEntry][] = [];
    for (const id of input.ids) ids.push([id, await entry(id, false)]);
    const named: [string, AssetUrlEntry][] = [];
    for (const alias of input.aliases) named.push([alias, await entry(aliased.get(alias), true)]);
    return { ids: Object.fromEntries(ids), aliases: Object.fromEntries(named) };
  }

  /**
   * The asset a project may reference by id, or null: one of the project's workspace that is the
   * project's own, from its library or a workspace library it links, or whose owner the caller can
   * view. An alias of the project may only be pointed at such an asset, because signing trusts the
   * alias (any viewer of the project resolves it). `executor` reads the asset: the transaction
   * that writes the alias.
   */
  async usableAsset(
    project: { id: string; workspaceId: string },
    assetId: string,
    userId: string,
    executor: Pick<Db, "select"> = this.db,
  ): Promise<Candidate | null> {
    const [row] = await this.candidates(project.id, [assetId.toLowerCase()], executor);
    if (!row || !(await this.usable(row, project, userId))) return null;
    return row;
  }

  private async usable(
    row: Candidate,
    project: { id: string; workspaceId: string },
    userId: string,
  ): Promise<boolean> {
    if (row.workspaceId !== project.workspaceId) return false;
    return (
      row.copied !== null ||
      row.projectId === project.id ||
      row.libraryProjectId === project.id ||
      // A workspace library this project links; any other only through its own read check.
      (row.libraryId !== null && row.libraryProjectId === null && row.linked !== null) ||
      (!currentShare() && (await this.assets.canView(row, userId)))
    );
  }

  private async candidates(
    projectId: string,
    ids: string[],
    executor: Pick<Db, "select"> = this.db,
  ): Promise<Candidate[]> {
    if (ids.length === 0) return [];
    return executor
      .select({
        id: assets.id,
        workspaceId: assets.workspaceId,
        projectId: assets.projectId,
        libraryId: assets.libraryId,
        libraryProjectId: libraries.projectId,
        linked: projectLibraryLinks.libraryId,
        copied: projectAssetReferences.assetId,
        mime: assets.mime,
        status: assets.status,
      })
      .from(assets)
      .leftJoin(
        projectAssetReferences,
        and(
          eq(projectAssetReferences.assetId, assets.id),
          eq(projectAssetReferences.projectId, projectId),
        ),
      )
      .leftJoin(libraries, eq(libraries.id, assets.libraryId))
      .leftJoin(
        projectLibraryLinks,
        and(
          eq(projectLibraryLinks.libraryId, assets.libraryId),
          eq(projectLibraryLinks.projectId, projectId),
        ),
      )
      .where(inArray(assets.id, ids));
  }

  /** At least the configured lifetime from now, rounded up to the next whole hour. */
  private expiry(now: number): number {
    const earliest = Math.floor(now / 1000) + this.config.ASSET_URL_TTL_SECONDS;
    return Math.ceil(earliest / EXPIRY_GRANULARITY_SECONDS) * EXPIRY_GRANULARITY_SECONDS;
  }
}
