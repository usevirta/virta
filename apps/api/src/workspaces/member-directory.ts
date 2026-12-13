import { effectiveScopes, type MemberDirectory } from "@virta/schema";
import {
  apiTokens,
  oauthGrants,
  projects,
  projectUserState,
  workspaceInvites,
  users,
  workspaceMembers,
  auditLog,
  type Db,
} from "@virta/schema/db";
import { ForbiddenError } from "@virta/schema/errors";
import { and, eq, gt, isNotNull, isNull, max, or } from "drizzle-orm";
import { memberRole } from "./access";
import type { z } from "zod";

export async function memberDirectory(
  db: Db,
  workspaceId: string,
  actorId: string,
): Promise<z.infer<typeof MemberDirectory>> {
  if (!(await memberRole(db, workspaceId, actorId))) throw new ForbiddenError();
  const membership = (table: typeof apiTokens | typeof oauthGrants) =>
    and(
      eq(table.workspaceId, workspaceMembers.workspaceId),
      eq(table.userId, workspaceMembers.userId),
    );
  const columns = (table: typeof apiTokens | typeof oauthGrants) => ({
    userId: table.userId,
    scopes: table.scopes,
    lastUsedAt: table.lastUsedAt,
    role: workspaceMembers.role,
  });
  const [active, opened, actions, pending, tokens, grants] = await Promise.all([
    // Overrides can lower a role to viewer, never deny opening a project.
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt)))
      .orderBy(projects.name),
    db
      .select({ userId: projectUserState.userId, last: max(projectUserState.lastOpenedAt) })
      .from(projectUserState)
      .innerJoin(projects, eq(projects.id, projectUserState.projectId))
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, projects.workspaceId),
          eq(workspaceMembers.userId, projectUserState.userId),
        ),
      )
      .where(eq(projects.workspaceId, workspaceId))
      .groupBy(projectUserState.userId),
    db
      .select({ userId: workspaceMembers.userId, last: max(auditLog.createdAt) })
      .from(auditLog)
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, auditLog.workspaceId),
          eq(workspaceMembers.userId, auditLog.actorId),
        ),
      )
      .where(and(eq(auditLog.workspaceId, workspaceId), eq(auditLog.actorKind, "user")))
      .groupBy(workspaceMembers.userId),
    db
      .select({
        id: workspaceInvites.id,
        userId: workspaceInvites.userId,
        email: workspaceInvites.email,
        role: workspaceInvites.role,
        createdAt: workspaceInvites.createdAt,
        inviter: users.name,
      })
      .from(workspaceInvites)
      .leftJoin(users, eq(users.id, workspaceInvites.invitedBy))
      .where(
        and(eq(workspaceInvites.workspaceId, workspaceId), isNull(workspaceInvites.acceptedAt)),
      )
      .orderBy(workspaceInvites.createdAt),
    db
      .select({ ...columns(apiTokens), name: apiTokens.name })
      .from(apiTokens)
      .innerJoin(workspaceMembers, membership(apiTokens))
      .where(
        and(
          eq(apiTokens.workspaceId, workspaceId),
          isNull(apiTokens.revokedAt),
          isNotNull(apiTokens.prefix),
          or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())),
        ),
      ),
    db
      .select({ ...columns(oauthGrants), name: oauthGrants.clientName })
      .from(oauthGrants)
      .innerJoin(workspaceMembers, membership(oauthGrants))
      .where(and(eq(oauthGrants.workspaceId, workspaceId), isNull(oauthGrants.revokedAt))),
  ]);
  const latest = new Map<string, Date>();
  for (const { userId, last } of [...opened, ...actions])
    if (last && last.getTime() > (latest.get(userId)?.getTime() ?? 0)) latest.set(userId, last);
  return {
    projects: active,
    activity: Array.from(latest, ([userId, last]) => ({
      userId,
      lastActiveAt: last.toISOString(),
    })),
    pending: pending.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    agents: [
      ...tokens.map((row) => ({ ...row, kind: "token" as const })),
      ...grants.map((row) => ({ ...row, kind: "oauth" as const })),
    ].map(({ role, scopes, lastUsedAt, ...row }) => ({
      ...row,
      scopes: effectiveScopes(scopes, role),
      lastUsedAt: lastUsedAt?.toISOString() ?? null,
    })),
  };
}
