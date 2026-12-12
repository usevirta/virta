import { can, resolveProjectRole, type WorkspaceRole } from "@virta/schema";
import { workspaceMembers, workspaces, type Db } from "@virta/schema/db";
import { ForbiddenError } from "@virta/schema/errors";
import { and, eq } from "drizzle-orm";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type LockedWorkspace = { id: string; name: string; role: WorkspaceRole };

/**
 * Locks the workspace row (`SELECT ... FOR UPDATE`) and returns the caller's role in it. All
 * member mutations take this lock first, so they run one at a time per workspace and the
 * last-admin checks that follow cannot race. Missing workspace and missing membership are
 * both `forbidden`, so existence is never revealed.
 */
export async function lockWorkspaceAsMember(
  tx: Tx,
  workspaceId: string,
  userId: string,
): Promise<LockedWorkspace> {
  const [workspace] = await tx
    .select({ id: workspaces.id, name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("update");
  const role = workspace ? await memberRole(tx, workspaceId, userId) : null;
  if (!workspace || role === null) throw new ForbiddenError("Not a member of this workspace");
  return { ...workspace, role };
}

/** Like `lockWorkspaceAsMember`, additionally requiring the `manageMembers` permission (admin). */
export async function lockWorkspaceAsAdmin(
  tx: Tx,
  workspaceId: string,
  userId: string,
): Promise<LockedWorkspace> {
  const workspace = await lockWorkspaceAsMember(tx, workspaceId, userId);
  assertCanManage(workspace.role);
  return workspace;
}

/** Credentials cannot change their owner's access, including via a differently cased UUID. */
export function assertOtherUser(actorId: string, targetId: string): void {
  if (actorId.toLowerCase() === targetId.toLowerCase())
    throw new ForbiddenError("Cannot change your own access");
}

export function assertCanManage(role: WorkspaceRole): void {
  const effective = resolveProjectRole(role, null, null);
  if (effective === null || !can(effective, "manageMembers")) {
    throw new ForbiddenError("Workspace admin role required");
  }
}

export async function memberRole(
  executor: Pick<Db, "select">,
  workspaceId: string,
  userId: string,
): Promise<WorkspaceRole | null> {
  const [row] = await executor
    .select({ role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)));
  return row?.role ?? null;
}
