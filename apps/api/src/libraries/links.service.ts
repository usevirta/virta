import { Inject, Injectable } from "@nestjs/common";
import { can, type Component } from "@virta/schema";
import {
  libraries,
  libraryVersions,
  projectLibraryComponentPins,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { ComponentsService } from "../components/components.service";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { LibrariesService } from "./libraries.service";
import { LibraryContentService, type VersionComponent } from "./library-content";
import { diffLibrary, type LibraryChange, type LibraryState } from "./library-diff";

type Executor = Pick<Db, "select">;

/** A component of a linked library as a project renders it: the master with its sources. */
export type LinkedComponentDto = Component & { template: string; css: string; js: string };

type VersionRef = { id: string; number: number };

export type LinkVersionDto = VersionRef & { changelog: string; publishedAt: string };

/** A workspace library linked to a project, and where the project stands on it. */
export type LinkDto = {
  libraryId: string;
  name: string;
  prefix: string;
  /** The version the project reads the library at (components without their own pin). */
  pinned: VersionRef | null;
  latest: LinkVersionDto | null;
  /** Components read at another version than `pinned` (accepted one by one). */
  componentPins: { componentId: string; number: number }[];
  /** Components and tokens that differ from the latest version: 0 when up to date. */
  updates: number;
};

/** A change of the latest version over what the project reads, with both sides of a component. */
export type LinkUpdateDto =
  | (Extract<LibraryChange, { kind: "token" }> & {
      before?: undefined;
      after?: undefined;
    })
  | (Extract<LibraryChange, { kind: "component" }> & {
      before: LinkedComponentDto | null;
      after: LinkedComponentDto | null;
    });

export type LinkUpdatesDto = {
  pinned: VersionRef | null;
  latest: LinkVersionDto | null;
  /** Versions published after the pinned one, newest first, for their changelogs. */
  versions: LinkVersionDto[];
  changes: LinkUpdateDto[];
};

/** A linked library's content at the versions the project reads it at. */
export type LinkedLibraryDto = {
  libraryId: string;
  name: string;
  prefix: string;
  components: LinkedComponentDto[];
  /** The token set of the pinned version, as stored: readers normalize it. */
  tokens: unknown;
};

type LinkRow = {
  libraryId: string;
  name: string;
  prefix: string | null;
  pinnedVersionId: string | null;
};

type Effective = {
  components: Map<string, VersionComponent>;
  tokens: unknown;
  state: LibraryState;
};

const dto = (entry: VersionComponent): LinkedComponentDto => ({
  ...entry.component,
  ...entry.source,
});

/**
 * Links of workspace libraries to projects (07 · Global library, M5-12). A project links a library
 * of its workspace at its latest published version and keeps reading it there, read-only, until it
 * accepts an update: all of it (the link moves to the latest version) or one component at a time
 * (a component pin, `project_library_component_pins`, which wins over the link's version for that
 * component). Library content is read from the versions' checkpoints (`LibraryContentService`).
 */
@Injectable()
export class LinksService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(LibrariesService) private readonly libraries: LibrariesService,
    @Inject(LibraryContentService) private readonly content: LibraryContentService,
    @Inject(ComponentsService) private readonly components: ComponentsService,
  ) {}

  /** The libraries the project links, for anyone who can view it. */
  async list(projectId: string, userId: string): Promise<LinkDto[]> {
    await this.projects.resolve(this.db, projectId, userId);
    const rows = await this.links(this.db, projectId);
    const result: LinkDto[] = [];
    for (const row of rows) result.push(await this.toDto(this.db, projectId, row));
    return result;
  }

  /**
   * Links library `libraryId` at its latest version. Needs edit rights on the project and
   * membership of the library's workspace, which must be the project's. The library row is
   * locked (shared) first: a delete in progress finishes before, and the link is then `not_found`.
   * A library without a published version, or already linked, is a `conflict`.
   */
  async link(projectId: string, userId: string, libraryId: string): Promise<LinkDto> {
    return this.db.transaction(async (tx) => {
      const { project } = await this.resolveForEdit(tx, projectId, userId);
      const { library } = await this.libraries.resolve(tx, libraryId, userId);
      if (library.workspaceId !== project.workspaceId) {
        throw new ForbiddenError("No access to this library");
      }
      const [locked] = await tx
        .select({ id: libraries.id })
        .from(libraries)
        .where(eq(libraries.id, libraryId))
        .for("share");
      if (!locked) throw new NotFoundError("Library not found");
      const latest = await this.latest(tx, libraryId);
      if (!latest) throw new ConflictError("The library has no published version yet");
      const [inserted] = await tx
        .insert(projectLibraryLinks)
        .values({ projectId, libraryId, pinnedVersionId: latest.id })
        .onConflictDoNothing()
        .returning({ libraryId: projectLibraryLinks.libraryId });
      if (!inserted) throw new ConflictError("The library is already linked");
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId: userId,
          actorKind: "user",
          action: "library.link",
          target: projectId,
          meta: { libraryId, name: library.name, version: latest.number },
        },
        tx,
      );
      return this.toDto(tx, projectId, {
        libraryId,
        name: library.name,
        prefix: library.prefix,
        pinnedVersionId: latest.id,
      });
    });
  }

  /** Removes the link (and its component pins); instances of its components stop rendering. */
  async unlink(projectId: string, userId: string, libraryId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { project } = await this.resolveForEdit(tx, projectId, userId);
      const removed = await tx
        .delete(projectLibraryLinks)
        .where(
          and(
            eq(projectLibraryLinks.projectId, projectId),
            eq(projectLibraryLinks.libraryId, libraryId),
          ),
        )
        .returning({ libraryId: projectLibraryLinks.libraryId });
      if (removed.length === 0) throw new NotFoundError("The library is not linked");
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId: userId,
          actorKind: "user",
          action: "library.unlink",
          target: projectId,
          meta: { libraryId },
        },
        tx,
      );
    });
  }

  /**
   * Pins the link at version `versionId` of the library and drops the component pins: "Accept all"
   * with the latest version, or going back to an older one.
   */
  async pin(
    projectId: string,
    userId: string,
    libraryId: string,
    versionId: string,
  ): Promise<LinkDto> {
    return this.db.transaction(async (tx) => {
      const { project } = await this.resolveForEdit(tx, projectId, userId);
      const link = await this.lockLink(tx, projectId, libraryId);
      const [version] = await tx
        .select({ id: libraryVersions.id, number: libraryVersions.number })
        .from(libraryVersions)
        .where(and(eq(libraryVersions.id, versionId), eq(libraryVersions.libraryId, libraryId)));
      if (!version) throw new NotFoundError("Library version not found");
      await this.moveLink(tx, projectId, libraryId, version.id);
      await this.recordUpdate(tx, project.workspaceId, userId, projectId, {
        libraryId,
        version: version.number,
      });
      return this.toDto(tx, projectId, { ...link, pinnedVersionId: version.id });
    });
  }

  /**
   * Accepts the latest version of one component: its pin moves there. When nothing differs from
   * the latest version any more, the link itself moves there and the component pins go.
   */
  async accept(
    projectId: string,
    userId: string,
    libraryId: string,
    componentId: string,
  ): Promise<LinkDto> {
    return this.db.transaction(async (tx) => {
      const { project } = await this.resolveForEdit(tx, projectId, userId);
      const link = await this.lockLink(tx, projectId, libraryId);
      const latest = await this.latest(tx, libraryId);
      if (!latest) throw new ConflictError("The library has no published version yet");
      const before = await this.effective(tx, projectId, link);
      const latestContent = await this.content.content(latest.id);
      const known =
        before?.state.components.has(componentId) === true ||
        latestContent.state.components.has(componentId);
      if (!known) throw new NotFoundError("Component not found in the library");
      await tx
        .insert(projectLibraryComponentPins)
        .values({ projectId, libraryId, componentId, versionId: latest.id })
        .onConflictDoUpdate({
          target: [
            projectLibraryComponentPins.projectId,
            projectLibraryComponentPins.libraryId,
            projectLibraryComponentPins.componentId,
          ],
          set: { versionId: latest.id },
        });
      const after = await this.effective(tx, projectId, link);
      const remaining = after ? diffLibrary(after.state, latestContent.state) : [];
      let pinnedVersionId = link.pinnedVersionId;
      if (remaining.length === 0) {
        await this.moveLink(tx, projectId, libraryId, latest.id);
        pinnedVersionId = latest.id;
      }
      await this.recordUpdate(tx, project.workspaceId, userId, projectId, {
        libraryId,
        componentId,
        version: latest.number,
      });
      return this.toDto(tx, projectId, { ...link, pinnedVersionId });
    });
  }

  /** What the latest version changes over what the project reads, with component previews. */
  async updates(projectId: string, userId: string, libraryId: string): Promise<LinkUpdatesDto> {
    await this.projects.resolve(this.db, projectId, userId);
    const link = await this.findLink(this.db, projectId, libraryId);
    const latest = await this.latest(this.db, libraryId);
    const pinned = await this.pinned(this.db, link, latest);
    const effective = await this.effective(this.db, projectId, link);
    if (!latest || !effective) return { pinned, latest, versions: [], changes: [] };
    const target = await this.content.content(latest.id);
    const versions = await this.db
      .select({
        id: libraryVersions.id,
        number: libraryVersions.number,
        changelog: libraryVersions.changelog,
        publishedAt: libraryVersions.publishedAt,
      })
      .from(libraryVersions)
      .where(
        and(
          eq(libraryVersions.libraryId, libraryId),
          gt(libraryVersions.number, pinned?.number ?? 0),
        ),
      )
      .orderBy(desc(libraryVersions.number));
    const changes = diffLibrary(effective.state, target.state).map((change): LinkUpdateDto => {
      if (change.kind === "token") return change;
      const before = effective.components.get(change.id);
      const after = target.components.get(change.id);
      return {
        ...change,
        before: before ? dto(before) : null,
        after: after ? dto(after) : null,
      };
    });
    return {
      pinned,
      latest,
      versions: versions.map((row) => ({ ...row, publishedAt: row.publishedAt.toISOString() })),
      changes,
    };
  }

  /** Content of every linked library at the versions the project reads it at, for rendering. */
  async linked(projectId: string, userId: string): Promise<LinkedLibraryDto[]> {
    await this.projects.resolve(this.db, projectId, userId);
    const rows = await this.links(this.db, projectId);
    const result: LinkedLibraryDto[] = [];
    for (const row of rows) {
      const effective = await this.effective(this.db, projectId, row);
      result.push({
        libraryId: row.libraryId,
        name: row.name,
        prefix: row.prefix ?? "",
        components: effective ? [...effective.components.values()].map(dto) : [],
        tokens: effective?.tokens ?? {},
      });
    }
    return result;
  }

  /**
   * Instances of the library's components in the project's pages and components, counted live
   * (as `ComponentsService` counts them): unlinking with instances in use asks for confirmation.
   */
  async usage(
    projectId: string,
    userId: string,
    libraryId: string,
  ): Promise<{ instances: number }> {
    const { rootDocId } = await this.projects.resolve(this.db, projectId, userId);
    const link = await this.findLink(this.db, projectId, libraryId);
    const effective = await this.effective(this.db, projectId, link);
    const tags = effective
      ? [...effective.components.values()].map((entry) => entry.component.tag)
      : [];
    return { instances: await this.components.tagInstances(projectId, rootDocId, tags) };
  }

  private async resolveForEdit(executor: Executor, projectId: string, userId: string) {
    const resolved = await this.projects.resolve(executor, projectId, userId);
    if (!can(resolved.role, "editProject")) {
      throw new ForbiddenError("Edit rights on the project required");
    }
    return resolved;
  }

  private links(executor: Executor, projectId: string): Promise<LinkRow[]> {
    return executor
      .select({
        libraryId: projectLibraryLinks.libraryId,
        name: libraries.name,
        prefix: libraries.prefix,
        pinnedVersionId: projectLibraryLinks.pinnedVersionId,
      })
      .from(projectLibraryLinks)
      .innerJoin(libraries, eq(libraries.id, projectLibraryLinks.libraryId))
      .where(eq(projectLibraryLinks.projectId, projectId))
      .orderBy(asc(libraries.name), asc(libraries.id));
  }

  /** The link of the project to `libraryId`; `not_found` when there is none. */
  private async findLink(
    executor: Executor,
    projectId: string,
    libraryId: string,
  ): Promise<LinkRow> {
    const rows = await this.links(executor, projectId);
    const row = rows.find((entry) => entry.libraryId === libraryId);
    if (!row) throw new NotFoundError("The library is not linked");
    return row;
  }

  /** `link1` with the link row locked, so updates of one link run one after the other. */
  private async lockLink(tx: Executor, projectId: string, libraryId: string): Promise<LinkRow> {
    const [locked] = await tx
      .select({ libraryId: projectLibraryLinks.libraryId })
      .from(projectLibraryLinks)
      .where(
        and(
          eq(projectLibraryLinks.projectId, projectId),
          eq(projectLibraryLinks.libraryId, libraryId),
        ),
      )
      .for("update");
    if (!locked) throw new NotFoundError("The library is not linked");
    return this.findLink(tx, projectId, libraryId);
  }

  private async moveLink(
    tx: Pick<Db, "update" | "delete">,
    projectId: string,
    libraryId: string,
    versionId: string,
  ): Promise<void> {
    await tx
      .update(projectLibraryLinks)
      .set({ pinnedVersionId: versionId })
      .where(
        and(
          eq(projectLibraryLinks.projectId, projectId),
          eq(projectLibraryLinks.libraryId, libraryId),
        ),
      );
    await tx
      .delete(projectLibraryComponentPins)
      .where(
        and(
          eq(projectLibraryComponentPins.projectId, projectId),
          eq(projectLibraryComponentPins.libraryId, libraryId),
        ),
      );
  }

  private recordUpdate(
    tx: Parameters<AuditService["record"]>[1],
    workspaceId: string,
    userId: string,
    projectId: string,
    meta: Record<string, string | number>,
  ): Promise<void> {
    return this.audit.record(
      {
        workspaceId,
        actorId: userId,
        actorKind: "user",
        action: "library.update",
        target: projectId,
        meta,
      },
      tx,
    );
  }

  private async latest(executor: Executor, libraryId: string): Promise<LinkVersionDto | null> {
    const [row] = await executor
      .select({
        id: libraryVersions.id,
        number: libraryVersions.number,
        changelog: libraryVersions.changelog,
        publishedAt: libraryVersions.publishedAt,
      })
      .from(libraryVersions)
      .where(eq(libraryVersions.libraryId, libraryId))
      .orderBy(desc(libraryVersions.number))
      .limit(1);
    return row ? { ...row, publishedAt: row.publishedAt.toISOString() } : null;
  }

  /** The link's version; the latest one for a link that follows it (no version pinned). */
  private async pinned(
    executor: Executor,
    link: LinkRow,
    latest: LinkVersionDto | null,
  ): Promise<VersionRef | null> {
    if (link.pinnedVersionId === null) {
      return latest ? { id: latest.id, number: latest.number } : null;
    }
    const [row] = await executor
      .select({ id: libraryVersions.id, number: libraryVersions.number })
      .from(libraryVersions)
      .where(eq(libraryVersions.id, link.pinnedVersionId));
    return row ?? null;
  }

  private componentPins(executor: Executor, projectId: string, libraryId: string) {
    return executor
      .select({
        componentId: projectLibraryComponentPins.componentId,
        versionId: projectLibraryComponentPins.versionId,
        number: libraryVersions.number,
      })
      .from(projectLibraryComponentPins)
      .innerJoin(libraryVersions, eq(libraryVersions.id, projectLibraryComponentPins.versionId))
      .where(
        and(
          eq(projectLibraryComponentPins.projectId, projectId),
          eq(projectLibraryComponentPins.libraryId, libraryId),
        ),
      )
      .orderBy(asc(projectLibraryComponentPins.componentId));
  }

  /** Effective tag by component id while the link and its per-component pins are locked. */
  async tagsForReplacement(tx: Executor, projectId: string, libraryId: string, budget: number) {
    const link = await this.lockLink(tx, projectId, libraryId);
    const baseId = link.pinnedVersionId ?? (await this.latest(tx, libraryId))?.id;
    if (!baseId) throw new ConflictError("No version linked");
    const pins = await this.componentPins(tx, projectId, libraryId);
    const versions = new Map<string, Map<string, string>>();
    for (const id of new Set([baseId, ...pins.map((p) => p.versionId)])) {
      const { tags, bytes } = await this.content.tags(tx, id, budget);
      budget -= bytes;
      versions.set(id, tags);
    }
    const result = new Map(versions.get(baseId));
    for (const pin of pins) {
      const tag = versions.get(pin.versionId)?.get(pin.componentId);
      if (tag) result.set(pin.componentId, tag);
      else result.delete(pin.componentId);
    }
    return result;
  }

  /**
   * What the project reads of a linked library: each component at its own pin when it has one,
   * at the link's version otherwise, and the tokens at the link's version. Null when the library
   * has no version to read.
   */
  private async effective(
    executor: Executor,
    projectId: string,
    link: LinkRow,
  ): Promise<Effective | null> {
    const versionId =
      link.pinnedVersionId ?? (await this.latest(executor, link.libraryId))?.id ?? null;
    if (versionId === null) return null;
    const base = await this.content.content(versionId);
    const components = new Map(base.components);
    const state: LibraryState = {
      components: new Map(base.state.components),
      tokens: base.state.tokens,
    };
    const pins = await this.componentPins(executor, projectId, link.libraryId);
    for (const pin of pins) {
      const pinned = await this.content.content(pin.versionId);
      const component = pinned.components.get(pin.componentId);
      const entry = pinned.state.components.get(pin.componentId);
      if (component) components.set(pin.componentId, component);
      else components.delete(pin.componentId);
      if (entry) state.components.set(pin.componentId, entry);
      else state.components.delete(pin.componentId);
    }
    return { components, tokens: base.tokens, state };
  }

  private async toDto(executor: Executor, projectId: string, row: LinkRow): Promise<LinkDto> {
    const latest = await this.latest(executor, row.libraryId);
    const pinned = await this.pinned(executor, row, latest);
    const pins = await this.componentPins(executor, projectId, row.libraryId);
    const effective = await this.effective(executor, projectId, row);
    const updates =
      latest && effective
        ? diffLibrary(effective.state, (await this.content.content(latest.id)).state).length
        : 0;
    return {
      libraryId: row.libraryId,
      name: row.name,
      prefix: row.prefix ?? "",
      pinned,
      latest,
      componentPins: pins
        .filter((pin) => pin.versionId !== pinned?.id)
        .map((pin) => ({ componentId: pin.componentId, number: pin.number })),
      updates,
    };
  }
}
