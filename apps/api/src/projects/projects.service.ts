import { Inject, Injectable } from "@nestjs/common";
import {
  BoardId,
  CURRENT_SCHEMA_VERSION,
  addBoard,
  can,
  createProjectDoc,
  newId,
  projectDoc,
  resolveProjectRole,
  type ProjectRole,
  type ProjectSettings,
} from "@virta/schema";
import {
  projectUserState,
  docUpdates,
  docCheckpoints,
  docs,
  projectGuests,
  projectMembersOverride,
  projects,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { ConflictError, ForbiddenError } from "@virta/schema/errors";
import { sql, and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import * as Y from "yjs";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService, type AuditActorKind } from "../audit/audit.service";
import { DB } from "../db/db.module";
import { currentShare } from "../share-links/share-context";
import { lockWorkspaceAsMember, memberRole, type Tx } from "../workspaces/access";
import { slugify, withRandomSuffix } from "../workspaces/slug";
import { ProjectHome } from "./project-home";

export type ProjectDto = {
  id: string;
  workspaceId: string;
  name: string;
  slug: string;
  /** `docs.id` of the project's root document: the collab document name is built from it. */
  rootDocId: string;
  /** The caller's resolved role on the project. */
  role: ProjectRole;
  createdAt: string;
  archivedAt: string | null;
};

/** Breakpoints of a new project: common desktop, tablet and phone widths. */
export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  breakpoints: [
    { id: "desktop", name: "Desktop", width: 1440 },
    { id: "tablet", name: "Tablet", width: 768 },
    { id: "mobile", name: "Mobile", width: 390 },
  ],
  defaultBreakpointId: "desktop",
  visualEditor: { writeTailwind: false },
};

/** Boards are user content, so the first one gets a neutral, non-localized name. */
export const DEFAULT_BOARD_NAME = "Board 1";
export const DEFAULT_LIBRARY_PREFIX = "app";

const MAX_SLUG_ATTEMPTS = 8;
const PROJECT_FALLBACK_SLUG = "project";

type ProjectRow = typeof projects.$inferSelect;

function toDto(row: ProjectRow, role: ProjectRole, rootDocId: string): ProjectDto {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    slug: row.slug,
    rootDocId,
    role,
    createdAt: row.createdAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class ProjectsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessEventsService) private readonly accessEvents: AccessEventsService,
  ) {
    this.home = new ProjectHome(db);
  }
  private readonly home: ProjectHome;

  /**
   * Creates a project with its root document and an initial checkpoint (one default board,
   * default breakpoints) in one transaction. The document is built here, once, because clients
   * start from an empty doc and sync.
   */
  async create(
    workspaceId: string,
    userId: string,
    input: { name: string; slug?: string | undefined },
    actorKind: AuditActorKind = "user",
  ): Promise<ProjectDto> {
    return this.db.transaction(async (tx) => {
      const workspace = await lockWorkspaceAsMember(tx, workspaceId, userId);
      const role = resolveProjectRole(workspace.role, null, null);
      if (role === null || !can(role, "createProject")) {
        throw new ForbiddenError("Editor or admin role required to create projects");
      }
      const project = await this.insertWithUniqueSlug(tx, workspaceId, userId, input);

      const [doc] = await tx
        .insert(docs)
        .values({ kind: "project", ownerId: project.id, schemaVersion: CURRENT_SCHEMA_VERSION })
        .returning({ id: docs.id });
      if (!doc) throw new Error("Project doc insert returned no row");
      await tx.insert(docCheckpoints).values({
        docId: doc.id,
        state: Buffer.from(Y.encodeStateAsUpdate(this.buildInitialDoc())),
        uptoUpdateId: 0n,
      });

      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind,
          action: "project.create",
          target: project.id,
          meta: { name: project.name, slug: project.slug },
        },
        tx,
      );
      return toDto(project, role, doc.id);
    });
  }

  /**
   * Projects of a workspace the caller can see: all of them for members (an override can only
   * restrict the role, never hide the project), and only the invited ones for guests. Archived
   * projects are listed only on request. No access at all is `forbidden`.
   */
  async list(workspaceId: string, userId: string, archived: boolean): Promise<ProjectDto[]> {
    const rows = await this.db
      .select({
        project: projects,
        starred: projectUserState.starred,
        opened: projectUserState.lastOpenedAt,
        guestCount: sql<number>`(select count(*)::int from ${projectGuests} where ${projectGuests.projectId} = ${projects.id})`,
        restricted: sql<boolean>`exists(select 1 from ${projectMembersOverride} where ${projectMembersOverride.projectId} = ${projects.id})`,
        revision: sql<string>`concat(
          (select max(${docUpdates.id}) from ${docUpdates} where ${docUpdates.docId} = ${docs.id}), '/',
          (select ${docCheckpoints.id} from ${docCheckpoints} where ${docCheckpoints.docId} = ${docs.id}
           order by ${docCheckpoints.uptoUpdateId} desc, ${docCheckpoints.createdAt} desc limit 1)
        )`,
        rootDocId: docs.id,
        workspaceRole: workspaceMembers.role,
        guest: projectGuests.permission,
        override: projectMembersOverride.role,
      })
      .from(projects)
      .innerJoin(docs, and(eq(docs.ownerId, projects.id), eq(docs.kind, "project")))
      .leftJoin(
        projectUserState,
        and(eq(projectUserState.projectId, projects.id), eq(projectUserState.userId, userId)),
      )
      .leftJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, projects.workspaceId),
          eq(workspaceMembers.userId, userId),
        ),
      )
      .leftJoin(
        projectGuests,
        and(eq(projectGuests.projectId, projects.id), eq(projectGuests.userId, userId)),
      )
      .leftJoin(
        projectMembersOverride,
        and(
          eq(projectMembersOverride.projectId, projects.id),
          eq(projectMembersOverride.userId, userId),
        ),
      )
      .where(
        and(
          eq(projects.workspaceId, workspaceId),
          archived ? isNotNull(projects.archivedAt) : isNull(projects.archivedAt),
        ),
      )
      .orderBy(asc(projects.name), asc(projects.id));

    const visible = rows.flatMap((row) => {
      const role = resolveProjectRole(row.workspaceRole, row.guest, row.override);
      return role === null
        ? []
        : [
            {
              ...toDto(row.project, role, row.rootDocId),
              mine: row.project.createdBy === userId,
              starred: row.starred ?? false,
              lastOpenedAt: row.opened?.toISOString() ?? null,
              restricted: row.restricted,
              guestCount: row.guestCount,
              revision: row.revision,
            },
          ];
    });
    if (visible.length === 0 && (await memberRole(this.db, workspaceId, userId)) === null) {
      const [anyGuest] = await this.db
        .select({ projectId: projectGuests.projectId })
        .from(projectGuests)
        .innerJoin(projects, eq(projects.id, projectGuests.projectId))
        .where(and(eq(projects.workspaceId, workspaceId), eq(projectGuests.userId, userId)))
        .limit(1);
      if (!anyGuest) throw new ForbiddenError("No access to this workspace");
    }
    return this.home.enrich(visible);
  }

  async open(projectId: string, userId: string) {
    const project = await this.get(projectId, userId);
    if (!currentShare() && !project.archivedAt) {
      await this.db
        .insert(projectUserState)
        .values({ projectId, userId, lastOpenedAt: sql`now()` })
        .onConflictDoUpdate({
          target: [projectUserState.userId, projectUserState.projectId],
          set: { lastOpenedAt: sql`greatest(${projectUserState.lastOpenedAt}, now())` },
        });
    }
    return project;
  }

  async setStar(projectId: string, userId: string, starred: boolean) {
    await this.resolve(this.db, projectId, userId);
    await this.db
      .insert(projectUserState)
      .values({ projectId, userId, starred })
      .onConflictDoUpdate({
        target: [projectUserState.userId, projectUserState.projectId],
        set: { starred },
      });
    return { starred };
  }

  async get(projectId: string, userId: string): Promise<ProjectDto> {
    const { project, role, rootDocId } = await this.resolve(this.db, projectId, userId);
    return toDto(project, role, rootDocId);
  }

  async rename(
    projectId: string,
    userId: string,
    name: string,
    agentWorkspace?: string,
  ): Promise<ProjectDto> {
    return this.db.transaction(async (tx) => {
      const { project, role, rootDocId } = await this.resolveActive(
        tx,
        projectId,
        userId,
        true,
        agentWorkspace,
      );
      assertCanManage(role);
      if (project.name === name) return toDto(project, role, rootDocId);
      const [updated] = await tx
        .update(projects)
        .set({ name })
        .where(eq(projects.id, projectId))
        .returning();
      if (!updated) throw new Error("Project vanished while locked");
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId: userId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "project.rename",
          target: projectId,
          meta: { from: { name: project.name }, to: { name } },
        },
        tx,
      );
      return toDto(updated, role, rootDocId);
    });
  }

  /** Idempotent: archiving an archived project (or the reverse) changes and audits nothing. */
  async setArchived(
    projectId: string,
    userId: string,
    archived: boolean,
    agentWorkspace?: string,
  ): Promise<ProjectDto> {
    const { dto, changed } = await this.db.transaction(async (tx) => {
      const { project, role, rootDocId } = await this.resolve(
        tx,
        projectId,
        userId,
        true,
        agentWorkspace,
      );
      assertCanManage(role);
      if ((project.archivedAt !== null) === archived) {
        return { dto: toDto(project, role, rootDocId), changed: false };
      }
      const [updated] = await tx
        .update(projects)
        .set({ archivedAt: archived ? new Date() : null })
        .where(eq(projects.id, projectId))
        .returning();
      if (!updated) throw new Error("Project vanished while locked");
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId: userId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: archived ? "project.archive" : "project.unarchive",
          target: projectId,
          meta: { name: project.name },
        },
        tx,
      );
      return { dto: toDto(updated, role, rootDocId), changed: true };
    });
    // Everyone connected to the project re-authorizes against its new state.
    if (changed) await this.accessEvents.changed({ projectId });
    return dto;
  }

  /** Rename and project access management are unavailable until the project is restored. */
  async resolveActive(
    executor: Pick<Db, "select">,
    projectId: string,
    userId: string,
    lock: boolean,
    agentWorkspace?: string,
  ) {
    const access = await this.resolve(executor, projectId, userId, lock, agentWorkspace);
    if (access.project.archivedAt !== null) throw new ForbiddenError("Project is archived");
    return access;
  }

  /**
   * Loads a project and the caller's role on it. A missing project and a missing role are both
   * `forbidden`, so existence is never revealed. `lock` takes the project row FOR UPDATE.
   */
  async resolve(
    executor: Pick<Db, "select">,
    projectId: string,
    userId: string,
    lock = false,
    agentWorkspace?: string,
  ): Promise<{ project: ProjectRow; role: ProjectRole; rootDocId: string }> {
    const query = executor
      .select()
      .from(projects)
      .where(
        and(
          eq(projects.id, projectId),
          agentWorkspace === undefined ? undefined : eq(projects.workspaceId, agentWorkspace),
        ),
      );
    const [project] = await (lock ? query.for("update") : query);
    if (!project) throw new ForbiddenError("No access to this project");
    const grant = currentShare();
    if (grant) {
      if (grant.projectId !== projectId || grant.userId !== userId || project.archivedAt)
        throw new ForbiddenError("Share access denied");
      const [root] = await executor
        .select({ id: docs.id })
        .from(docs)
        .where(and(eq(docs.ownerId, projectId), eq(docs.kind, "project")));
      if (!root) throw new ForbiddenError("Share access denied");
      return { project, role: grant.role, rootDocId: root.id };
    }
    const role = await this.memberRoleForProject(executor, project, userId);
    const [root] = await executor
      .select({ id: docs.id })
      .from(docs)
      .where(and(eq(docs.ownerId, projectId), eq(docs.kind, "project")));
    if (!root) throw new Error(`Project ${projectId} has no root document`);
    return { project, role, rootDocId: root.id };
  }

  async memberRoleForProject(
    executor: Pick<Db, "select">,
    project: { id: string; workspaceId: string },
    userId: string,
  ) {
    const projectId = project.id;
    const [workspaceRole, [guest], [override]] = await Promise.all([
      memberRole(executor, project.workspaceId, userId),
      executor
        .select({ permission: projectGuests.permission })
        .from(projectGuests)
        .where(and(eq(projectGuests.projectId, projectId), eq(projectGuests.userId, userId))),
      executor
        .select({ role: projectMembersOverride.role })
        .from(projectMembersOverride)
        .where(
          and(
            eq(projectMembersOverride.projectId, projectId),
            eq(projectMembersOverride.userId, userId),
          ),
        ),
    ]);
    const role = resolveProjectRole(
      workspaceRole,
      guest?.permission ?? null,
      override?.role ?? null,
    );
    if (role === null) throw new ForbiddenError("No access to this project");
    return role;
  }

  private buildInitialDoc(): Y.Doc {
    const doc = createProjectDoc(
      { settings: DEFAULT_PROJECT_SETTINGS, libraryPrefix: DEFAULT_LIBRARY_PREFIX },
      "system",
    );
    addBoard(
      projectDoc(doc),
      {
        id: BoardId.parse(newId()),
        name: DEFAULT_BOARD_NAME,
        order: 0,
        nodes: {},
        flows: {},
        startingPoints: {},
      },
      "system",
    );
    return doc;
  }

  private async insertWithUniqueSlug(
    tx: Tx,
    workspaceId: string,
    userId: string,
    input: { name: string; slug?: string | undefined },
  ): Promise<ProjectRow> {
    const base = input.slug ?? slugify(input.name, PROJECT_FALLBACK_SLUG);
    for (let attempt = 0; attempt < (input.slug ? 1 : MAX_SLUG_ATTEMPTS); attempt++) {
      const slug = attempt === 0 ? base : withRandomSuffix(base);
      const [row] = await tx
        .insert(projects)
        .values({ workspaceId, name: input.name, slug, createdBy: userId })
        .onConflictDoNothing({ target: [projects.workspaceId, projects.slug] })
        .returning();
      if (row) return row;
    }
    throw new ConflictError(
      input.slug ? "Project slug already taken" : "Could not allocate a unique project slug",
    );
  }
}

/** Renaming and archiving need the same rights as creating a project (admin or editor). */
function assertCanManage(role: ProjectRole): void {
  if (!can(role, "createProject")) {
    throw new ForbiddenError("Editor or admin role required");
  }
}
