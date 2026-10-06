export const WORKSPACE_ROLES = ["admin", "editor", "viewer"] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

export const GUEST_PERMISSIONS = ["view", "comment", "edit"] as const;
export type GuestPermission = (typeof GUEST_PERMISSIONS)[number];

export const PROJECT_OVERRIDE_ROLES = ["editor", "viewer"] as const;
export type ProjectOverrideRole = (typeof PROJECT_OVERRIDE_ROLES)[number];

export const PROJECT_ROLES = [
  "admin",
  "editor",
  "viewer",
  "guest-edit",
  "guest-comment",
  "guest-view",
] as const;
/** The role a user effectively holds on one project. */
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const PERMISSION_ACTIONS = [
  "manageMembers",
  "createProject",
  "editGlobalLibrary",
  "editProject",
  "comment",
  "view",
  "export",
  "connectGitAndTokens",
] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

// Transcribed from docs/10-collaborazione.md, "Workspace e ruoli".
const MATRIX: Record<ProjectRole, ReadonlySet<PermissionAction>> = {
  admin: new Set(PERMISSION_ACTIONS),
  editor: new Set([
    "createProject",
    "editGlobalLibrary",
    "editProject",
    "comment",
    "view",
    "export",
    "connectGitAndTokens",
  ]),
  viewer: new Set(["comment", "view", "export"]),
  "guest-edit": new Set(["editProject", "comment", "view", "export"]),
  "guest-comment": new Set(["comment", "view"]),
  "guest-view": new Set(["view"]),
};

/** Whether a subject holding `role` on a project may perform `action`. */
export function can(role: ProjectRole, action: PermissionAction): boolean {
  return MATRIX[role].has(action);
}

const MEMBER_RANK: Record<WorkspaceRole, number> = { viewer: 0, editor: 1, admin: 2 };

/**
 * Resolves the role a user holds on a project.
 *
 * - A workspace member gets their workspace role, which a project override
 *   (`project_members_override`) can only restrict, never raise.
 * - Without membership, a project guest gets `guest-<permission>`; overrides
 *   do not apply to guests.
 * - Membership wins over a guest invitation when both exist.
 * - Returns null when the user has neither: no access to the project.
 */
export function resolveProjectRole(
  workspaceRole: WorkspaceRole | null,
  guestPermission: GuestPermission | null,
  override: ProjectOverrideRole | null,
): ProjectRole | null {
  if (workspaceRole !== null) {
    if (override !== null && MEMBER_RANK[override] < MEMBER_RANK[workspaceRole]) {
      return override;
    }
    return workspaceRole;
  }
  if (guestPermission !== null) {
    return `guest-${guestPermission}`;
  }
  return null;
}
