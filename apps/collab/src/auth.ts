import { createHash, timingSafeEqual } from "node:crypto";
import { can, parseDocumentName, resolveProjectRole, type ProjectRole } from "@virta/schema";
import {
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
  readCookie,
  resolveSession,
  sessionCookieName,
  type SessionLifetime,
  type SessionRedis,
} from "@virta/schema/session";
import { and, eq } from "drizzle-orm";
import type { onAuthenticatePayload } from "@hocuspocus/server";

/** Who is behind a connection. Internal services act without a user (M0-24 maps this to an actor). */
export type Actor = { kind: "user"; userId: string } | { kind: "service" };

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
   */
  canWrite: boolean;
};

/** Reason codes sent to the client in the permission-denied message (shared domain codes). */
export type DenialReason = "unauthenticated" | "forbidden";

/** Rejects one document connection; Hocuspocus forwards `reason` to the provider. */
export class ConnectionDenied extends Error {
  constructor(readonly reason: DenialReason) {
    super(reason === "unauthenticated" ? "Authentication required" : "Not allowed");
    this.name = "ConnectionDenied";
  }
}

export type AuthDeps = {
  db: Db;
  redis: SessionRedis;
  sessionCookieSecure: boolean;
  sessionLifetime: SessionLifetime;
  /** Shared secret for internal services; undefined disables service connections. */
  serviceToken: string | undefined;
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
  const [row] = await db
    .select({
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
  return resolveProjectRole(row.workspaceRole, row.guest, row.override);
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
): Promise<{ role: ProjectRole; canWrite: boolean } | null> {
  if (owner.kind === "project") {
    const role = await projectRoleOf(db, owner.projectId, userId);
    return role === null ? null : { role, canWrite: can(role, "editProject") };
  }
  const [library] = await db
    .select({ projectId: libraries.projectId, workspaceRole: workspaceMembers.role })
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
  return role === null ? null : { role, canWrite: can(role, "editGlobalLibrary") };
}

type AuthenticatePayload = Pick<
  onAuthenticatePayload,
  "documentName" | "token" | "requestHeaders" | "connectionConfig"
>;

/**
 * Builds the `onAuthenticate` hook. A non-empty provider token must be the service token;
 * otherwise the session cookie must resolve to a user who can view the document's owner. Users
 * without the write permission get a read-only connection: the server acknowledges but never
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
    if (payload.token !== "") {
      if (!isServiceToken(payload.token, deps.serviceToken)) {
        throw new ConnectionDenied("unauthenticated");
      }
      actor = { kind: "service" };
    } else {
      const sessionId = readCookie(payload.requestHeaders.get("cookie"), cookieName);
      const userId = sessionId
        ? await resolveSession(deps.redis, sessionId, deps.sessionLifetime)
        : null;
      if (userId === null) throw new ConnectionDenied("unauthenticated");
      actor = { kind: "user", userId };
    }

    // Unknown documents and documents without access are indistinguishable to the client.
    const resolved = await resolveDoc(deps.db, docId);
    if (resolved === null) throw new ConnectionDenied("forbidden");
    const { kind: docKind, owner } = resolved;
    if (actor.kind === "service") {
      return { actor, docId, docKind, owner, role: null, canWrite: true };
    }

    const access = await accessTo(deps.db, owner, actor.userId);
    if (access === null || !can(access.role, "view")) throw new ConnectionDenied("forbidden");
    payload.connectionConfig.readOnly = !access.canWrite;
    return { actor, docId, docKind, owner, role: access.role, canWrite: access.canWrite };
  };
}
