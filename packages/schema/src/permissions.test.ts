import { describe, expect, it } from "vitest";
import { workspaceRole } from "./db/identity";
import { guestPermission, projectOverrideRole } from "./db/projects";
import {
  GUEST_PERMISSIONS,
  PERMISSION_ACTIONS,
  PROJECT_OVERRIDE_ROLES,
  PROJECT_ROLES,
  WORKSPACE_ROLES,
  can,
  resolveProjectRole,
  type PermissionAction,
  type ProjectRole,
} from "./permissions";

// Rows of the table in docs/10-collaborazione.md, "Workspace e ruoli".
// Columns: admin, editor, viewer, guest-edit, guest-comment, guest-view.
const TABLE: Record<
  PermissionAction,
  readonly [boolean, boolean, boolean, boolean, boolean, boolean]
> = {
  manageMembers: [true, false, false, false, false, false],
  createProject: [true, true, false, false, false, false],
  editGlobalLibrary: [true, true, false, false, false, false],
  editProject: [true, true, false, true, false, false],
  comment: [true, true, true, true, true, false],
  view: [true, true, true, true, true, true],
  export: [true, true, true, true, false, false],
  connectGitAndTokens: [true, true, false, false, false, false],
};

describe("can", () => {
  it("covers every action and role", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...PERMISSION_ACTIONS].sort());
  });

  const cells = PERMISSION_ACTIONS.flatMap((action) =>
    PROJECT_ROLES.map((role, i) => [action, role, TABLE[action][i]] as const),
  );
  it.each(cells)("%s as %s -> %s", (action, role, expected) => {
    expect(can(role, action)).toBe(expected);
  });

  it("gives guests no workspace-level permissions", () => {
    const guests: ProjectRole[] = ["guest-edit", "guest-comment", "guest-view"];
    const workspaceLevel: PermissionAction[] = [
      "manageMembers",
      "createProject",
      "editGlobalLibrary",
      "connectGitAndTokens",
    ];
    for (const g of guests) for (const a of workspaceLevel) expect(can(g, a)).toBe(false);
  });
});

describe("resolveProjectRole", () => {
  it("returns the workspace role without override", () => {
    for (const r of WORKSPACE_ROLES) expect(resolveProjectRole(r, null, null)).toBe(r);
  });

  it("lets an override restrict a member", () => {
    expect(resolveProjectRole("editor", null, "viewer")).toBe("viewer");
    expect(resolveProjectRole("admin", null, "editor")).toBe("editor");
    expect(resolveProjectRole("admin", null, "viewer")).toBe("viewer");
  });

  it("ignores an override that would raise a role", () => {
    expect(resolveProjectRole("viewer", null, "editor")).toBe("viewer");
    expect(resolveProjectRole("editor", null, "editor")).toBe("editor");
  });

  it("maps guest permissions to guest roles and ignores overrides", () => {
    expect(resolveProjectRole(null, "edit", null)).toBe("guest-edit");
    expect(resolveProjectRole(null, "comment", null)).toBe("guest-comment");
    expect(resolveProjectRole(null, "view", "editor")).toBe("guest-view");
  });

  it("prefers membership over a guest invitation", () => {
    expect(resolveProjectRole("editor", "view", null)).toBe("editor");
  });

  it("returns null with neither membership nor guest access", () => {
    expect(resolveProjectRole(null, null, null)).toBeNull();
    expect(resolveProjectRole(null, null, "viewer")).toBeNull();
  });
});

describe("db enum parity", () => {
  it("keeps the db enums equal to the shared value lists", () => {
    expect(workspaceRole.enumValues).toEqual([...WORKSPACE_ROLES]);
    expect(guestPermission.enumValues).toEqual([...GUEST_PERMISSIONS]);
    expect(projectOverrideRole.enumValues).toEqual([...PROJECT_OVERRIDE_ROLES]);
  });
});
