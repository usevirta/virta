import { Inject, Injectable } from "@nestjs/common";
import { type ProjectOverrideRole, type WorkspaceRole } from "@virta/schema";
import { projectMembersOverride, type Db } from "@virta/schema/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@virta/schema/errors";
import { and, eq } from "drizzle-orm";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService } from "../audit/audit.service";
import { DB } from "../db/db.module";
import {
  assertOtherUser,
  assertCanManage,
  lockWorkspaceAsAdmin,
  memberRole,
} from "../workspaces/access";
import { ProjectsService } from "./projects.service";

export type OverrideDto = { userId: string; role: ProjectOverrideRole };

/** Validation issue code of an override that would not lower the member's workspace role. */
export const OVERRIDE_NOT_LOWER = "override_not_lower";

const RANK: Record<WorkspaceRole, number> = { viewer: 0, editor: 1, admin: 2 };

/**
 * Per-project member restrictions (`project_members_override`, 10 · Workspace e ruoli): an admin
 * lowers a workspace member's role on one project. An override never raises a role; more access
 * on one project is given by inviting the person as a guest. Every change re-authorizes the
 * member's live collab connections on the project.
 */
@Injectable()
export class OverridesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessEventsService) private readonly accessEvents: AccessEventsService,
  ) {}

  /** Workspace members see the project's restrictions; guests do not. */
  async list(projectId: string, actorId: string, agentWorkspace?: string): Promise<OverrideDto[]> {
    const { project } = await this.projects.resolveActive(
      this.db,
      projectId,
      actorId,
      false,
      agentWorkspace,
    );
    const role = await memberRole(this.db, project.workspaceId, actorId);
    if (role === null) {
      throw new ForbiddenError("Workspace members only");
    }
    if (agentWorkspace) assertCanManage(role);
    return this.db
      .select({ userId: projectMembersOverride.userId, role: projectMembersOverride.role })
      .from(projectMembersOverride)
      .where(eq(projectMembersOverride.projectId, projectId))
      .orderBy(projectMembersOverride.userId);
  }

  /**
   * Restricts a member on the project. Runs under the workspace lock, like role changes, so the
   * check against the member's current workspace role cannot race one.
   */
  async set(
    projectId: string,
    actorId: string,
    targetId: string,
    role: ProjectOverrideRole,
    agentWorkspace?: string,
  ): Promise<OverrideDto> {
    const changed = await this.db.transaction(async (tx) => {
      const { project } = await this.projects.resolveActive(
        tx,
        projectId,
        actorId,
        true,
        agentWorkspace,
      );
      if (agentWorkspace) assertOtherUser(actorId, targetId);
      await lockWorkspaceAsAdmin(tx, project.workspaceId, actorId);
      const workspaceRole = await memberRole(tx, project.workspaceId, targetId);
      if (workspaceRole === null) throw new NotFoundError("Member not found");
      if (RANK[role] >= RANK[workspaceRole]) {
        throw new ValidationError([
          {
            path: ["role"],
            code: OVERRIDE_NOT_LOWER,
            message:
              "A project restriction can only lower a member's role; invite the person as a guest to give more access",
          },
        ]);
      }
      const where = and(
        eq(projectMembersOverride.projectId, projectId),
        eq(projectMembersOverride.userId, targetId),
      );
      const [current] = await tx
        .select({ role: projectMembersOverride.role })
        .from(projectMembersOverride)
        .where(where);
      if (current?.role === role) return false;
      await tx
        .insert(projectMembersOverride)
        .values({ projectId, userId: targetId, role })
        .onConflictDoUpdate({
          target: [projectMembersOverride.projectId, projectMembersOverride.userId],
          set: { role },
        });
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "permission.project_override_set",
          target: targetId,
          meta: { projectId, workspaceRole, from: current?.role ?? null, to: role },
        },
        tx,
      );
      return true;
    });
    if (changed) await this.accessEvents.changed({ projectId, userId: targetId });
    return { userId: targetId, role };
  }

  /** Lifts a restriction; idempotent, so clearing a member without one changes nothing. */
  async clear(
    projectId: string,
    actorId: string,
    targetId: string,
    agentWorkspace?: string,
  ): Promise<boolean> {
    const changed = await this.db.transaction(async (tx) => {
      const { project } = await this.projects.resolveActive(
        tx,
        projectId,
        actorId,
        true,
        agentWorkspace,
      );
      if (agentWorkspace) assertOtherUser(actorId, targetId);
      await lockWorkspaceAsAdmin(tx, project.workspaceId, actorId);
      const [removed] = await tx
        .delete(projectMembersOverride)
        .where(
          and(
            eq(projectMembersOverride.projectId, projectId),
            eq(projectMembersOverride.userId, targetId),
          ),
        )
        .returning({ role: projectMembersOverride.role });
      if (!removed) return false;
      await this.audit.record(
        {
          workspaceId: project.workspaceId,
          actorId,
          actorKind: agentWorkspace ? "agent" : "user",
          action: "permission.project_override_clear",
          target: targetId,
          meta: { projectId, role: removed.role },
        },
        tx,
      );
      return true;
    });
    if (changed) await this.accessEvents.changed({ projectId, userId: targetId });
    return changed;
  }
}
