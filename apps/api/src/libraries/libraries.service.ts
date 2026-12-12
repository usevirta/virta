import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  addComponent,
  can,
  ImportId,
  projectDoc,
  type Component,
  componentSourceDocId,
  createComponentSourceDoc,
  createProjectDoc,
  CURRENT_SCHEMA_VERSION,
  LibraryPrefix,
  resolveProjectRole,
  type ComponentId,
  type ComponentSource,
  type ProjectRole,
} from "@virta/schema";
import {
  docCheckpoints,
  docs,
  libraries,
  libraryVersions,
  projectLibraryLinks,
  type Db,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError, NotFoundError } from "@virta/schema/errors";
import { and, count, eq, inArray, max } from "drizzle-orm";
import * as Y from "yjs";
import { AuditService } from "../audit/audit.service";
import { DB } from "../db/db.module";
import { DEFAULT_PROJECT_SETTINGS } from "../projects/projects.service";
import { lockWorkspaceAsMember, memberRole } from "../workspaces/access";

export type LibraryDto = {
  id: string;
  workspaceId: string;
  name: string;
  /** Tag prefix of the library's components (`acme` for `acme-button`). */
  prefix: string;
  /** `docs.id` of the library document (the draft). */
  docId: string;
  /** The caller's role, from their workspace membership. */
  role: ProjectRole;
  createdAt: string;
  /** Number of the latest published version; null before the first publish. */
  latestVersion: number | null;
  /** Projects linked to the library: it cannot be deleted while any is. */
  linkedProjects: number;
};

type LibraryRow = typeof libraries.$inferSelect;

type Executor = Pick<Db, "select">;

/** A workspace library the caller can see, with their role. */
export type ResolvedLibrary = { library: LibraryRow & { prefix: string }; role: ProjectRole };

/**
 * Workspace libraries (07 · Global library): created with their own document, edited as a draft
 * by workspace admins and editors, and visible to every member of the workspace (never guests).
 * The draft lives in the library document; projects only see published versions (M5-11, M5-12).
 */
@Injectable()
export class LibrariesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /**
   * The workspace library `libraryId` and the caller's role. A missing library, a project
   * library and a library of a workspace the caller is not a member of are all `forbidden`, so
   * existence is never revealed.
   */
  async resolve(executor: Executor, libraryId: string, userId: string): Promise<ResolvedLibrary> {
    const [library] = await executor.select().from(libraries).where(eq(libraries.id, libraryId));
    const role =
      library?.scope === "workspace"
        ? resolveProjectRole(await memberRole(executor, library.workspaceId, userId), null, null)
        : null;
    if (!library || role === null) {
      throw new ForbiddenError("No access to this library");
    }
    return { library: { ...library, prefix: library.prefix ?? "" }, role };
  }

  /** `resolve`, additionally requiring the right to edit workspace libraries (admin, editor). */
  async resolveForEdit(
    executor: Executor,
    libraryId: string,
    userId: string,
  ): Promise<ResolvedLibrary> {
    const resolved = await this.resolve(executor, libraryId, userId);
    if (!can(resolved.role, "editGlobalLibrary")) {
      throw new ForbiddenError("Admin or editor role required to edit libraries");
    }
    return resolved;
  }

  /** The workspace libraries, for any member of the workspace. */
  async list(
    workspaceId: string,
    userId: string,
    visibleProjects?: string[],
  ): Promise<LibraryDto[]> {
    const role = resolveProjectRole(await memberRole(this.db, workspaceId, userId), null, null);
    if (role === null) throw new ForbiddenError("Not a member of this workspace");
    const rows = await this.db
      .select()
      .from(libraries)
      .where(and(eq(libraries.workspaceId, workspaceId), eq(libraries.scope, "workspace")))
      .orderBy(libraries.name, libraries.id);
    const stats = await this.stats(
      rows.map((row) => row.id),
      this.db,
      visibleProjects,
    );
    return rows.map((row) => this.toDto(row, role, stats));
  }

  async get(libraryId: string, userId: string, visibleProjects?: string[]): Promise<LibraryDto> {
    const { library, role } = await this.resolve(this.db, libraryId, userId);
    return this.toDto(library, role, await this.stats([library.id], this.db, visibleProjects));
  }

  /**
   * Creates a workspace library with its document and initial checkpoint, in one transaction.
   * The workspace row is locked first, so two creations with the same prefix cannot race past
   * the check (the unique index backs it up).
   */
  async create(
    workspaceId: string,
    userId: string,
    input: { name: string; prefix: string },
    starter?: readonly { component: Component; source: ComponentSource }[],
    skipExisting = false,
    actorKind: "agent" | "user" = "user",
  ): Promise<LibraryDto> {
    const prefix = LibraryPrefix.parse(input.prefix);
    return this.db.transaction(async (tx) => {
      const workspace = await lockWorkspaceAsMember(tx, workspaceId, userId);
      const role = resolveProjectRole(workspace.role, null, null);
      if (role === null || !can(role, "editGlobalLibrary")) {
        throw new ForbiddenError("Admin or editor role required to create libraries");
      }
      const [taken] = await tx
        .select()
        .from(libraries)
        .where(and(eq(libraries.workspaceId, workspaceId), eq(libraries.prefix, prefix)));
      if (taken && skipExisting) return this.toDto(taken, role, await this.stats([taken.id], tx));
      if (taken) throw new ConflictError("Another library of the workspace uses this prefix");

      const id = randomUUID();
      const [doc] = await tx
        .insert(docs)
        .values({ kind: "library", ownerId: id, schemaVersion: CURRENT_SCHEMA_VERSION })
        .returning({ id: docs.id });
      if (!doc) throw new Error("Library doc insert returned no row");
      const state = createProjectDoc(
        { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: prefix },
        "system",
      );
      if (starter) {
        const draft = projectDoc(state);
        draft.imports.set(
          ImportId.parse("tailwindcss4"),
          { kind: "tailwind", version: "4.3.5", css: '@import "tailwindcss";' },
          "system",
        );
        for (const { component, source } of starter) {
          addComponent(draft, component, "system");
          const sourceId = componentSourceDocId(doc.id, component.id);
          await tx
            .insert(docs)
            .values({ id: sourceId, kind: "component", ownerId: id, parentDocId: doc.id });
          await tx.insert(docCheckpoints).values({
            docId: sourceId,
            state: Buffer.from(Y.encodeStateAsUpdate(createComponentSourceDoc(source, "system"))),
            uptoUpdateId: 0n,
          });
        }
      }
      await tx.insert(docCheckpoints).values({
        docId: doc.id,
        state: Buffer.from(Y.encodeStateAsUpdate(state)),
        uptoUpdateId: 0n,
      });
      const [library] = await tx
        .insert(libraries)
        .values({ id, scope: "workspace", workspaceId, name: input.name, prefix, docId: doc.id })
        .returning();
      if (!library) throw new Error("Library insert returned no row");
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind,
          action: "library.create",
          target: id,
          meta: { name: input.name, prefix },
        },
        tx,
      );
      return this.toDto(library, role, new Map());
    });
  }

  async rename(
    libraryId: string,
    userId: string,
    name: string,
    actorKind: "agent" | "user" = "user",
  ): Promise<LibraryDto> {
    return this.db.transaction(async (tx) => {
      const { library, role } = await this.resolveForEdit(tx, libraryId, userId);
      const [row] = await tx
        .update(libraries)
        .set({ name })
        .where(eq(libraries.id, libraryId))
        .returning();
      if (!row) throw new NotFoundError("Library not found");
      await this.audit.record(
        {
          workspaceId: library.workspaceId,
          actorId: userId,
          actorKind,
          action: "library.rename",
          target: libraryId,
          meta: { from: library.name, to: name },
        },
        tx,
      );
      return this.toDto(row, role, await this.stats([libraryId], tx));
    });
  }

  /**
   * Deletes a library nobody links, with its versions and its documents (the draft and the
   * component sources under it). A linked library is a `conflict`: projects must unlink first.
   */
  async delete(
    libraryId: string,
    userId: string,
    actorKind: "agent" | "user" = "user",
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const { library } = await this.resolveForEdit(tx, libraryId, userId);
      // Locks the row: a link created meanwhile waits for the delete, then fails on the key.
      await tx
        .select({ id: libraries.id })
        .from(libraries)
        .where(eq(libraries.id, libraryId))
        .for("update");
      const [links] = await tx
        .select({ n: count() })
        .from(projectLibraryLinks)
        .where(eq(projectLibraryLinks.libraryId, libraryId));
      if ((links?.n ?? 0) > 0) throw new ConflictError("Projects still link this library");
      await tx.delete(libraryVersions).where(eq(libraryVersions.libraryId, libraryId));
      await tx.delete(libraries).where(eq(libraries.id, libraryId));
      // Component sources cascade from the library document, checkpoints and updates with them.
      await tx.delete(docs).where(eq(docs.id, library.docId));
      await this.audit.record(
        {
          workspaceId: library.workspaceId,
          actorId: userId,
          actorKind,
          action: "library.delete",
          target: libraryId,
          meta: { name: library.name, prefix: library.prefix },
        },
        tx,
      );
    });
  }

  /**
   * The source subdocument of a component of the library draft, created with its initial
   * checkpoint (empty, or holding `source`) when it does not exist yet; asking again returns the
   * same one, as it is. Like the project endpoint (07 · Component), under the library document.
   */
  async createComponentSource(
    libraryId: string,
    componentId: ComponentId,
    userId: string,
    source: ComponentSource = { template: "", css: "", js: "" },
  ): Promise<{ sourceDocId: string }> {
    return this.db.transaction(async (tx) => {
      const { library } = await this.resolveForEdit(tx, libraryId, userId);
      // Holds off a concurrent delete until the source exists (it then goes with the library).
      const [shared] = await tx
        .select({ id: libraries.id })
        .from(libraries)
        .where(eq(libraries.id, libraryId))
        .for("share");
      if (!shared) throw new NotFoundError("Library not found");
      const id = componentSourceDocId(library.docId, componentId);
      const [inserted] = await tx
        .insert(docs)
        .values({ id, kind: "component", ownerId: libraryId, parentDocId: library.docId })
        .onConflictDoNothing({ target: docs.id })
        .returning({ id: docs.id });
      if (inserted) {
        const state = Y.encodeStateAsUpdate(createComponentSourceDoc(source, "system"));
        await tx
          .insert(docCheckpoints)
          .values({ docId: id, state: Buffer.from(state), uptoUpdateId: 0n });
        return { sourceDocId: id };
      }
      const [existing] = await tx
        .select({ kind: docs.kind, ownerId: docs.ownerId, parentDocId: docs.parentDocId })
        .from(docs)
        .where(eq(docs.id, id));
      if (
        existing?.kind !== "component" ||
        existing.ownerId !== libraryId ||
        existing.parentDocId !== library.docId
      ) {
        throw new ConflictError("Another document holds this component source id");
      }
      return { sourceDocId: id };
    });
  }

  /** Latest version number and linked project count of each library. */
  private async stats(
    ids: string[],
    executor: Executor,
    visibleProjects?: string[],
  ): Promise<Map<string, { latest: number | null; links: number }>> {
    const out = new Map<string, { latest: number | null; links: number }>();
    if (ids.length === 0) return out;
    const versions = await executor
      .select({ id: libraryVersions.libraryId, latest: max(libraryVersions.number) })
      .from(libraryVersions)
      .where(inArray(libraryVersions.libraryId, ids))
      .groupBy(libraryVersions.libraryId);
    const links = await executor
      .select({ id: projectLibraryLinks.libraryId, n: count() })
      .from(projectLibraryLinks)
      .where(
        and(
          inArray(projectLibraryLinks.libraryId, ids),
          visibleProjects && inArray(projectLibraryLinks.projectId, visibleProjects),
        ),
      )
      .groupBy(projectLibraryLinks.libraryId);
    for (const id of ids) out.set(id, { latest: null, links: 0 });
    for (const row of versions) out.get(row.id)!.latest = row.latest;
    for (const row of links) out.get(row.id)!.links = row.n;
    return out;
  }

  private toDto(
    row: LibraryRow,
    role: ProjectRole,
    stats: Map<string, { latest: number | null; links: number }>,
  ): LibraryDto {
    const own = stats.get(row.id);
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      prefix: row.prefix ?? "",
      docId: row.docId,
      role,
      createdAt: row.createdAt.toISOString(),
      latestVersion: own?.latest ?? null,
      linkedProjects: own?.links ?? 0,
    };
  }
}
