import { can, type PermissionAction, type ProjectRole } from "./permissions";

/**
 * Scopes an agent credential (personal API token or OAuth grant) can carry. Each MCP tool
 * requires one or more; the user's role on the project still applies on top of it.
 */
export const OPT_IN_SCOPES = [
  "projects",
  "guests",
  "shareLinks",
  "members",
  "overrides",
  "library",
  "libraryPublish",
  "export",
  "git",
] as const;
export const MCP_SCOPES = [
  "read",
  "write",
  "comment",
  "lock",
  "wireframe",
  ...OPT_IN_SCOPES,
] as const;
/**
 * Asked for when a client names no scope, and advertised in the MCP challenge: everything. The
 * consent screen grants the core scopes the role allows and leaves each opt-in scope unchecked.
 */
export const DEFAULT_MCP_SCOPES = MCP_SCOPES;
export const MCP_CREDENTIAL_LIMITS = {
  read: { limit: 600, windowSeconds: 60 },
  write: { limit: 60, windowSeconds: 60 },
  sensitive: { limit: 15, windowSeconds: 60 },
} as const;

export function requiresOptIn(scope: McpScope): boolean {
  return OPT_IN_SCOPES.some((item) => item === scope);
}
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
  projects: "createProject",
  guests: "createProject",
  shareLinks: "createProject",
  members: "manageMembers",
  overrides: "manageMembers",
  library: "editGlobalLibrary",
  libraryPublish: "editGlobalLibrary",
  export: "export",
  git: "connectGitAndTokens",
};

/**
 * `read` is implied by every credential: an agent always opens the project before acting in it,
 * so a credential without it could be issued and then fail on first use.
 */
export function withImpliedScopes(granted: readonly string[]): McpScope[] {
  return MCP_SCOPES.filter((scope) => scope === "read" || granted.includes(scope));
}

/**
 * The scopes a credential grants under the role its owner holds now: what was granted (with the
 * implied `read`), minus what the role no longer allows. A viewer keeps at most read, comment and export.
 */
export function effectiveScopes(granted: readonly string[], role: ProjectRole): McpScope[] {
  return withImpliedScopes(granted).filter((scope) => can(role, SCOPE_PERMISSION[scope]));
}
