import { can, type PermissionAction, type ProjectRole } from "./permissions";

/**
 * Scopes an agent credential (personal API token, later OAuth grant) can carry. Each MCP tool
 * requires one; the user's role on the project still applies on top of it.
 */
export const MCP_SCOPES = ["read", "write", "comment", "lock", "wireframe"] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export function isMcpScope(value: string): value is McpScope {
  return (MCP_SCOPES as readonly string[]).includes(value);
}

/** The role permission each scope needs (10 · Workspace and roles). */
const SCOPE_PERMISSION: Record<McpScope, PermissionAction> = {
  read: "view",
  write: "editProject",
  comment: "comment",
  lock: "editProject",
  wireframe: "editProject",
};

/**
 * The scopes a credential grants under the role its owner holds now: what was granted, minus
 * what the role no longer allows. A viewer keeps at most read and comment.
 */
export function effectiveScopes(granted: readonly string[], role: ProjectRole): McpScope[] {
  return MCP_SCOPES.filter(
    (scope) => granted.includes(scope) && can(role, SCOPE_PERMISSION[scope]),
  );
}
