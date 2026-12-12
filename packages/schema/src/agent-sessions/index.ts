import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  agentSessions,
  apiTokens,
  oauthGrants,
  oauthTokens,
  projectMembersOverride,
  projects,
  libraries,
  users,
  workspaceMembers,
  type Db,
} from "../db";
import { effectiveScopes, type McpScope } from "../mcp-scopes";
import { can, resolveProjectRole, type ProjectRole, type WorkspaceRole } from "../permissions";

/**
 * Agent sessions (12 · MCP server, 10 · Multiplayer): an MCP client working in one project or library for
 * one user. The MCP server opens collab connections as the session; the collab server resolves
 * the session again (never trusting the MCP server's word for who the user is or what it may do).
 */
export type LiveAgentSession = {
  id: string;
  projectId: string;
  libraryId?: null;
  workspaceId: string;
  userId: string;
  userName: string;
  clientName: string;
  role: WorkspaceRole;
  /** The user's role on the session's project (a project override can narrow the workspace's). */
  projectRole: ProjectRole;
  /** Granted scopes the user's current role on the project still allows. */
  scopes: McpScope[];
};

export type LiveLibrarySession = Omit<LiveAgentSession, "projectId" | "libraryId"> & {
  projectId: null;
  libraryId: string;
};

const LABEL_MAX = 120;

/** The name agents show in presence and lock badges: `<client name> · <user name>`. */
export function agentLabel(clientName: string, userName: string): string {
  const label = `${clientName} · ${userName}`;
  return label.length <= LABEL_MAX ? label : `${label.slice(0, LABEL_MAX - 1)}…`;
}

const AGENT_TOKEN_PREFIX = "agent:";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SESSION_SECRET = /^[A-Za-z0-9_-]{43}$/;

/** A fresh collab secret for an agent session (256 bits, base64url) and its stored hash. */
export function generateAgentSessionSecret(): { secret: string; hash: string } {
  const secret = randomBytes(32).toString("base64url");
  return { secret, hash: hashAgentSessionSecret(secret) };
}

export function hashAgentSessionSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export type AgentCollabCredential = {
  sessionId: string;
  /** Proves the session: its hash is stored on the `agent_sessions` row. */
  sessionSecret: string;
  /** The MCP server's collab credential (COLLAB_AGENT_TOKEN), good for agent sessions only. */
  agentToken: string;
};

/**
 * Collab provider token of an agent session: the session id, the session's secret and the agent
 * credential that proves the connection comes from the MCP server.
 */
export function agentCollabToken(credential: AgentCollabCredential): string {
  return `${AGENT_TOKEN_PREFIX}${credential.sessionId}:${credential.sessionSecret}:${credential.agentToken}`;
}

export function parseAgentCollabToken(token: string): AgentCollabCredential | null {
  if (!token.startsWith(AGENT_TOKEN_PREFIX)) return null;
  const rest = token.slice(AGENT_TOKEN_PREFIX.length);
  const sessionId = rest.slice(0, 36);
  const sessionSecret = rest.slice(37, 80);
  if (!UUID.test(sessionId) || rest[36] !== ":" || rest[80] !== ":") return null;
  if (!SESSION_SECRET.test(sessionSecret)) return null;
  const agentToken = rest.slice(81);
  return agentToken === "" ? null : { sessionId, sessionSecret, agentToken };
}

function sameHash(stored: string | null, secret: string): boolean {
  if (stored === null) return false;
  const expected = Buffer.from(stored, "hex");
  const actual = Buffer.from(hashAgentSessionSecret(secret), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export type FindLiveAgentSessionOptions = {
  /** When given, the session's secret must match: how the collab server authenticates it. */
  secret?: string;
  now?: Date;
};

/**
 * The session if it has not ended, its credential (API token or OAuth grant) is still valid, and
 * its user is still a member of the target workspace with access to the target; null
 * otherwise.
 */
export async function findLiveAgentSession(
  db: Pick<Db, "select">,
  sessionId: string,
  options: FindLiveAgentSessionOptions = {},
): Promise<LiveAgentSession | LiveLibrarySession | null> {
  const now = options.now ?? new Date();
  const [row] = await db
    .select({
      id: agentSessions.id,
      projectId: agentSessions.projectId,
      libraryId: agentSessions.libraryId,
      libraryWorkspace: libraries.workspaceId,
      clientName: agentSessions.clientName,
      secretHash: agentSessions.secretHash,
      grantId: agentSessions.grantId,
      workspaceId: projects.workspaceId,
      token: {
        userId: apiTokens.userId,
        workspaceId: apiTokens.workspaceId,
        scopes: apiTokens.scopes,
        expiresAt: apiTokens.expiresAt,
        revokedAt: apiTokens.revokedAt,
      },
      grant: {
        userId: oauthGrants.userId,
        workspaceId: oauthGrants.workspaceId,
        scopes: oauthGrants.scopes,
        revokedAt: oauthGrants.revokedAt,
      },
      accessToken: {
        grantId: oauthTokens.grantId,
        kind: oauthTokens.kind,
        scopes: oauthTokens.scopes,
        expiresAt: oauthTokens.expiresAt,
      },
    })
    .from(agentSessions)
    .leftJoin(projects, eq(projects.id, agentSessions.projectId))
    .leftJoin(
      libraries,
      and(
        eq(libraries.id, agentSessions.libraryId),
        eq(libraries.scope, "workspace"),
        isNull(libraries.projectId),
      ),
    )
    .leftJoin(apiTokens, eq(apiTokens.id, agentSessions.tokenId))
    .leftJoin(oauthGrants, eq(oauthGrants.id, agentSessions.grantId))
    .leftJoin(oauthTokens, eq(oauthTokens.id, agentSessions.tokenRowId))
    .where(and(eq(agentSessions.id, sessionId), isNull(agentSessions.endedAt)));
  if (!row) return null;
  if (options.secret !== undefined && !sameHash(row.secretHash, options.secret)) return null;
  // An OAuth session acts with one access token of its grant: that token's scopes (within the
  // grant) and its expiry apply, not the grant's.
  const { grant, accessToken } = row;
  const credential =
    row.token !== null &&
    row.token.revokedAt === null &&
    (row.token.expiresAt === null || row.token.expiresAt > now)
      ? row.token
      : grant !== null &&
          grant.revokedAt === null &&
          accessToken !== null &&
          accessToken.kind === "access" &&
          accessToken.expiresAt > now &&
          row.grantId === accessToken.grantId
        ? {
            ...grant,
            scopes: accessToken.scopes.filter((scope) => grant.scopes.includes(scope)),
          }
        : null;
  const workspaceId = row.projectId === null ? row.libraryWorkspace : row.workspaceId;
  if (!workspaceId || credential === null || credential.workspaceId !== workspaceId) return null;
  const [member] = await db
    .select({
      role: workspaceMembers.role,
      userName: users.name,
      override: projectMembersOverride.role,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .leftJoin(
      projectMembersOverride,
      and(
        row.projectId
          ? eq(projectMembersOverride.projectId, row.projectId)
          : isNull(projectMembersOverride.projectId),
        eq(projectMembersOverride.userId, workspaceMembers.userId),
      ),
    )
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.userId, credential.userId),
      ),
    );
  if (!member) return null;
  const projectRole = resolveProjectRole(member.role, null, member.override);
  if (projectRole === null) return null;
  const scopes = effectiveScopes(credential.scopes, projectRole);
  const common = {
    id: row.id,
    workspaceId,
    userId: credential.userId,
    userName: member.userName,
    clientName: row.clientName,
    role: member.role,
    projectRole,
    scopes,
  };
  if (row.projectId !== null) return { ...common, projectId: row.projectId, libraryId: null };
  if (!row.libraryId || !can(member.role, "editGlobalLibrary") || !scopes.includes("library"))
    return null;
  return { ...common, projectId: null, libraryId: row.libraryId };
}
