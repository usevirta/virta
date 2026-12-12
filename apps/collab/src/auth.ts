import { createHash, timingSafeEqual } from "node:crypto";
import { can, parseDocumentName, resolveProjectRole, type ProjectRole } from "@virta/schema";
import { findLiveAgentSession, parseAgentCollabToken } from "@virta/schema/agent-sessions";
import {
  resolveShare,
  docs,
  libraries,
  projectGuests,
  projectMembersOverride,
  projects,
  workspaceMembers,
  type Db,
  type DocKind,
} from "@virta/schema/db";
import {
  peekSession,
  readCookie,
  resolveSession,
  sessionCookieName,
  type SessionLifetime,
  type SessionReader,
  type SessionRedis,
} from "@virta/schema/session";
import { and, eq } from "drizzle-orm";
import type { AccessEntry } from "./access-revalidation";
import type { Config } from "./config";
import type { SocketGate } from "./socket-gate";
import type { onAuthenticatePayload } from "@hocuspocus/server";

/**
 * Who is behind a connection. Internal services act without a user (M0-24 maps this to an
 * actor); an agent session acts for its user, within the user's role and the granted scopes.
 */
export type Actor =
  | { kind: "user"; userId: string }
  | { kind: "agent"; userId: string; agentSessionId: string }
  | { kind: "service" };

/** What a document belongs to: the root project or library its `docs` row chain ends at. */
export type DocOwner =
  { kind: "project"; projectId: string } | { kind: "library"; libraryId: string };

/** Per-connection context set by `onAuthenticate`, available to every later hook. */
export type ConnectionContext = {
  actor: Actor;
  docId: string;
  /** Kind of the document itself; page and component sources are subdocuments (subdocs.ts). */
  docKind: DocKind;
  owner: DocOwner;
  /** The user's effective role on the owner; null for service connections. */
  role: ProjectRole | null;
  /**
   * Write permission from the role alone. Source subdocuments additionally require the object
   * lock (lock-enforcement.ts), so the effective mode is the connection's `readOnly` flag.
   * `role` and `canWrite` are updated in place when access is re-checked (access-revalidation.ts).
   */
  canWrite: boolean;
  /** The session the connection was opened with (user connections), re-checked periodically. */
  sessionId: string | null;
  /** Workspace and project of the owner (user connections); routes access events. */
  scope?: AccessScopeIds;
  /** Output gate of the WebSocket carrying the connection (server.ts). */
  gate?: SocketGate;
  /** Live authorization state of a user connection (access-revalidation.ts). */
  authorization?: AccessEntry;
  /**
   * Source subdocuments: end of the lock lease that makes the connection writable, on the
   * collab process's monotonic clock; writes after it are rejected (lock-enforcement.ts).
   */
  lockDeadline?: number;
};

/** Where an owner lives: its workspace and, for project documents and libraries, the project. */
export type AccessScopeIds = { workspaceId: string; projectId: string | null };

/** Reason codes sent to the client in the permission-denied message (shared domain codes). */
export type DenialReason = "unauthenticated" | "forbidden";

/** Rejects one document connection; Hocuspocus forwards `reason` to the provider. */
export class ConnectionDenied extends Error {
  constructor(readonly reason: DenialReason) {
    super(reason === "unauthenticated" ? "Authentication required" : "Not allowed");
    this.name = "ConnectionDenied";
  }
}

/** Connection authentication renews the session; background re-checks only read it. */
export type AuthRedis = SessionRedis & SessionReader;

export type AuthDeps = {
  db: Db;
  redis: AuthRedis;
  sessionCookieSecure: boolean;
  sessionLifetime: SessionLifetime;
  /** Shared secret for internal services; undefined disables service connections. */
  serviceToken: string | undefined;
  /** The MCP server's agent-only credential; undefined disables agent sessions. */
  agentToken: string | undefined;
};

/** Subdocument chains are one level deep today; the bound only guards against corrupt data. */
const MAX_DOC_DEPTH = 4;

/**
 * Browsers always send Origin on WebSocket upgrades, so only the web app's origin may open a
 * cookie-authenticated socket (cross-site WebSocket hijacking defence). Upgrades without Origin
 * come from non-browser clients, which cannot carry a victim's cookies.
 */
export function isAllowedOrigin(origin: string | undefined, webUrl: string): boolean {
  return origin === undefined || origin === new URL(webUrl).origin;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Constant-time comparison; hashing first makes the inputs equal length. */
export function isServiceToken(token: string, expected: string | undefined): boolean {
  return expected !== undefined && timingSafeEqual(digest(token), digest(expected));
}

/** A document's own kind and the root project or library it belongs to. */
export type ResolvedDoc = { kind: DocKind; owner: DocOwner };

/**
 * Walks `parent_doc_id` up to the root document. Page and component subdocuments are authorized
 * against the project or library of their root; every document in the chain must have the same
 * owner, otherwise the chain is treated as corrupt and refused.
 */
export async function resolveDoc(db: Db, docId: string): Promise<ResolvedDoc | null> {
  const load = async (id: string) =>
    (
      await db
        .select({ kind: docs.kind, ownerId: docs.ownerId, parentDocId: docs.parentDocId })
        .from(docs)
        .where(eq(docs.id, id))
    )[0];
  let doc = await load(docId);
  if (!doc) return null;
  const { kind, ownerId } = doc;
  for (let depth = 0; doc.parentDocId !== null; depth++) {
    if (depth >= MAX_DOC_DEPTH) return null;
    doc = await load(doc.parentDocId);
    if (!doc || doc.ownerId !== ownerId) return null;
  }
  if (doc.kind === "project") return { kind, owner: { kind: "project", projectId: ownerId } };
  if (doc.kind === "library") return { kind, owner: { kind: "library", libraryId: ownerId } };
  return null;
}

/** The user's effective role on a project (M0-15 rules), or null without access. */
export async function projectRoleOf(
  db: Db,
  projectId: string,
  userId: string,
): Promise<ProjectRole | null> {
  return (await projectAccessOf(db, projectId, userId))?.role ?? null;
}

export async function projectAccessOf(
  db: Pick<Db, "select">,
  projectId: string,
  userId: string,
): Promise<{ role: ProjectRole; workspaceId: string } | null> {
  const [row] = await db
    .select({
      workspaceId: projects.workspaceId,
      workspaceRole: workspaceMembers.role,
      guest: projectGuests.permission,
      override: projectMembersOverride.role,
    })
    .from(projects)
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
    .where(eq(projects.id, projectId));
  if (!row) return null;
  const role = resolveProjectRole(row.workspaceRole, row.guest, row.override);
  return role === null ? null : { role, workspaceId: row.workspaceId };
}

/**
 * Role and write permission on a document owner. Project documents need `editProject` to write.
 * A project-scoped library follows its project; a workspace library is open to workspace members
 * (never guests) and needs `editGlobalLibrary` to write.
 */
async function accessTo(
  db: Db,
  owner: DocOwner,
  userId: string,
): Promise<{ role: ProjectRole; canWrite: boolean; scope: AccessScopeIds } | null> {
  if (owner.kind === "project") {
    const access = await projectAccessOf(db, owner.projectId, userId);
    if (access === null) return null;
    return {
      role: access.role,
      canWrite: can(access.role, "editProject"),
      scope: { workspaceId: access.workspaceId, projectId: owner.projectId },
    };
  }
  const [library] = await db
    .select({
      projectId: libraries.projectId,
      workspaceId: libraries.workspaceId,
      workspaceRole: workspaceMembers.role,
    })
    .from(libraries)
    .leftJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, libraries.workspaceId),
        eq(workspaceMembers.userId, userId),
      ),
    )
    .where(eq(libraries.id, owner.libraryId));
  if (!library) return null;
  if (library.projectId !== null) {
    return accessTo(db, { kind: "project", projectId: library.projectId }, userId);
  }
  const role = resolveProjectRole(library.workspaceRole, null, null);
  if (role === null) return null;
  return {
    role,
    canWrite: can(role, "editGlobalLibrary"),
    scope: { workspaceId: library.workspaceId, projectId: null },
  };
}

/** Builds the auth dependencies from the collab configuration. */
export function authDepsFrom(
  config: Pick<
    Config,
    | "SESSION_COOKIE_SECURE"
    | "SESSION_TTL_SECONDS"
    | "SESSION_ABSOLUTE_TTL"
    | "COLLAB_SERVICE_TOKEN"
    | "COLLAB_AGENT_TOKEN"
  >,
  db: Db,
  redis: AuthRedis,
): AuthDeps {
  return {
    db,
    redis,
    sessionCookieSecure: config.SESSION_COOKIE_SECURE,
    sessionLifetime: {
      ttlSeconds: config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: config.SESSION_ABSOLUTE_TTL,
    },
    serviceToken: config.COLLAB_SERVICE_TOKEN,
    agentToken: config.COLLAB_AGENT_TOKEN,
  };
}

/** Outcome of re-checking an open connection: its current access, or why it has none. */
export type AccessVerdict =
  { ok: true; role: ProjectRole | null; canWrite: boolean } | { ok: false; reason: DenialReason };

export type AccessCheck = (
  context: Pick<ConnectionContext, "actor" | "owner" | "sessionId">,
) => Promise<AccessVerdict>;

/**
 * Re-checks an authenticated connection against the current state: the session must still exist
 * and belong to the same user, and the user must still be able to view the owner. Service
 * connections are not tied to a session or role. Infrastructure errors propagate (the caller
 * decides how to fail closed).
 *
 * The session is only read, never renewed: a connection left open without activity must not keep
 * its session alive past the sliding lifetime. The absolute lifetime still applies.
 */
export function createAccessCheck(deps: AuthDeps): AccessCheck {
  return async ({ actor, owner, sessionId }) => {
    if (actor.kind === "service") return { ok: true, role: null, canWrite: true };
    if (actor.kind === "agent") {
      const agent = await agentAccess(deps.db, actor.agentSessionId, owner);
      return agent.ok ? { ok: true, role: agent.role, canWrite: agent.canWrite } : agent;
    }
    if (sessionId?.startsWith("share:")) {
      const grant = await resolveShare(deps.db, deps.redis, sessionId, false);
      return grant &&
        grant.userId === actor.userId &&
        owner.kind === "project" &&
        grant.projectId === owner.projectId
        ? { ok: true, role: grant.role, canWrite: false }
        : { ok: false, reason: "forbidden" };
    }
    const userId =
      sessionId === null ? null : await peekSession(deps.redis, sessionId, deps.sessionLifetime);
    if (userId !== actor.userId) return { ok: false, reason: "unauthenticated" };
    const access = await accessTo(deps.db, owner, actor.userId);
    if (access === null || !can(access.role, "view")) return { ok: false, reason: "forbidden" };
    return { ok: true, role: access.role, canWrite: access.canWrite };
  };
}

/**
 * A live session opens only its own target. Global drafts require library edit rights even
 * for reads, while project connections can be read-only.
 */
async function agentAccess(
  db: Db,
  agentSessionId: string,
  owner: DocOwner,
  secret?: string,
): Promise<
  | { ok: true; role: ProjectRole; canWrite: boolean; scope: AccessScopeIds; userId: string }
  | { ok: false; reason: DenialReason }
> {
  const session = await findLiveAgentSession(
    db,
    agentSessionId,
    secret === undefined ? {} : { secret },
  );
  if (session === null) return { ok: false, reason: "unauthenticated" };
  if (
    owner.kind === "project"
      ? owner.projectId !== session.projectId
      : owner.libraryId !== session.libraryId
  ) {
    return { ok: false, reason: "forbidden" };
  }
  const access = await accessTo(db, owner, session.userId);
  if (
    access === null ||
    access.scope.workspaceId !== session.workspaceId ||
    !can(access.role, "view") ||
    !session.scopes.includes("read") ||
    (owner.kind === "library" &&
      (access.scope.projectId !== null ||
        !can(access.role, "editGlobalLibrary") ||
        !session.scopes.includes("library")))
  ) {
    return { ok: false, reason: "forbidden" };
  }
  return {
    ok: true,
    role: access.role,
    canWrite: access.canWrite && (owner.kind === "library" || session.scopes.includes("write")),
    scope: access.scope,
    userId: session.userId,
  };
}

type AuthenticatePayload = Pick<
  onAuthenticatePayload,
  "documentName" | "token" | "requestHeaders" | "connectionConfig"
>;

/**
 * Builds the `onAuthenticate` hook. An agent token (the MCP server's agent credential, an agent
 * session's id and that session's secret) opens the session's documents as the agent,
 * with its user's access narrowed by the scopes; the agent credential alone opens nothing, and
 * the service token is never accepted in an agent token. Share sessions are read-only and
 * restricted to their project. Outside these paths and service auth, the session cookie must
 * resolve to a user who can view the owner and matches any supplied account hint.
 * Users without write permission get a read-only connection: the server acknowledges but never
 * applies their updates, so clients do not diverge.
 *
 * Lock enforcement (lock-enforcement.ts) narrows this further: page and component source
 * subdocuments are writable only by the lock holder and read-only for everyone else.
 */
export function createAuthenticator(deps: AuthDeps) {
  const cookieName = sessionCookieName(deps.sessionCookieSecure);

  return async function authenticate(payload: AuthenticatePayload): Promise<ConnectionContext> {
    const docId = parseDocumentName(payload.documentName);
    if (docId === null) throw new ConnectionDenied("forbidden");

    let actor: Actor;
    let sessionId: string | null = null;
    if (payload.token.startsWith("share:")) {
      const grant = await resolveShare(deps.db, deps.redis, payload.token);
      if (!grant) throw new ConnectionDenied("forbidden");
      const resolved = await resolveDoc(deps.db, docId);
      if (resolved?.owner.kind !== "project" || resolved.owner.projectId !== grant.projectId)
        throw new ConnectionDenied("forbidden");
      payload.connectionConfig.readOnly = true;
      return {
        actor: { kind: "user", userId: grant.userId },
        docId,
        docKind: resolved.kind,
        owner: resolved.owner,
        role: grant.role,
        canWrite: false,
        sessionId: payload.token,
        scope: { workspaceId: grant.workspaceId, projectId: grant.projectId },
      };
    }
    const agentToken = parseAgentCollabToken(payload.token);
    if (agentToken !== null) {
      // Only the MCP server holds the agent credential, and only it knows the session's secret
      // (its hash is on the session row); the session id alone is public in presence.
      if (!isServiceToken(agentToken.agentToken, deps.agentToken)) {
        throw new ConnectionDenied("unauthenticated");
      }
      const resolved = await resolveDoc(deps.db, docId);
      if (
        resolved === null ||
        (resolved.owner.kind === "library" &&
          resolved.kind !== "library" &&
          resolved.kind !== "component")
      )
        throw new ConnectionDenied("forbidden");
      const agent = await agentAccess(
        deps.db,
        agentToken.sessionId,
        resolved.owner,
        agentToken.sessionSecret,
      );
      if (!agent.ok) throw new ConnectionDenied(agent.reason);
      payload.connectionConfig.readOnly = !agent.canWrite;
      return {
        actor: { kind: "agent", userId: agent.userId, agentSessionId: agentToken.sessionId },
        docId,
        docKind: resolved.kind,
        owner: resolved.owner,
        role: agent.role,
        canWrite: agent.canWrite,
        sessionId: null,
        scope: agent.scope,
      };
    }
    // An offline replica belongs to one account. The hint only restricts cookie auth.
    if (payload.token !== "" && !payload.token.startsWith("user:")) {
      if (!isServiceToken(payload.token, deps.serviceToken)) {
        throw new ConnectionDenied("unauthenticated");
      }
      actor = { kind: "service" };
    } else {
      sessionId = readCookie(payload.requestHeaders.get("cookie"), cookieName) ?? null;
      const userId = sessionId
        ? await resolveSession(deps.redis, sessionId, deps.sessionLifetime)
        : null;
      if (userId === null || (payload.token && payload.token !== "user:" + userId))
        throw new ConnectionDenied("unauthenticated");
      actor = { kind: "user", userId };
    }

    // Unknown documents and documents without access are indistinguishable to the client.
    const resolved = await resolveDoc(deps.db, docId);
    if (resolved === null) throw new ConnectionDenied("forbidden");
    const { kind: docKind, owner } = resolved;
    if (actor.kind === "service") {
      return { actor, docId, docKind, owner, role: null, canWrite: true, sessionId };
    }

    const access = await accessTo(deps.db, owner, actor.userId);
    if (access === null || !can(access.role, "view")) throw new ConnectionDenied("forbidden");
    payload.connectionConfig.readOnly = !access.canWrite;
    return {
      actor,
      docId,
      docKind,
      owner,
      role: access.role,
      canWrite: access.canWrite,
      sessionId,
      scope: access.scope,
    };
  };
}
