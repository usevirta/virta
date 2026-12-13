import { createHash } from "node:crypto";
import {
  can,
  presenceName,
  projectDoc,
  resolveProjectRole,
  type McpScope,
  type AuditAction,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  agentLabel,
  findLiveAgentSession,
  generateAgentSessionSecret,
} from "@virta/schema/agent-sessions";
import {
  agentSessions,
  auditLog,
  libraries,
  docs,
  projectMembersOverride,
  projects,
  users,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { restoreKeys } from "@virta/schema/db/restore-request";
import { ConflictError, ForbiddenError, LockedError, NotFoundError } from "@virta/schema/errors";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { AgentCollabClient, WriteRefusedError, type AgentCollabOptions } from "./collab-client";
import type { McpActor } from "../tools/registry";
import type { LockRegistry } from "@virta/schema/lock-registry";
import type { LockGrant } from "@virta/schema/locks";
import type { Redis } from "ioredis";
import type * as Y from "yjs";

export type SessionLog = (entry: {
  level: "info" | "warn";
  message: string;
  agentSessionId: string;
  reason?: string;
}) => void;

export type AgentSessionsOptions = {
  db: Db;
  redis: Pick<Redis, "exists">;
  redisPrefix: string;
  locks: LockRegistry;
  /** The collab server and the MCP server's agent-only credential there (COLLAB_AGENT_TOKEN). */
  collab: { url: string; agentToken: string };
  /** A session without calls for this long ends and releases its locks. */
  idleMs?: number;
  /** How often held locks are renewed; well under the lock TTL. */
  heartbeatMs?: number;
  log?: SessionLog;
  /** Opens the collab connection; replaced only in tests. */
  connect?: (options: AgentCollabOptions) => Promise<AgentCollabClient>;
};

export type SessionEndReason =
  | "restore"
  | "start_failed"
  | "idle"
  | "connection_lost"
  | "shutdown"
  /** The MCP client's own session ended (it closed it, or it expired). */
  | "client_closed"
  /** The credential was revoked or the user lost access to the project. */
  | "access_lost";

/** The session has ended (or is ending): it takes no new locks and makes no more changes. */
export class SessionEndedError extends ConflictError {
  constructor() {
    super("The agent session has ended; call again to start a new one");
  }
}

const DEFAULT_IDLE_MS = 5 * 60_000;
const DEFAULT_HEARTBEAT_MS = 20_000;
export type SessionTarget =
  { projectId: string; libraryId?: never } | { libraryId: string; projectId?: never };
const TargetId = z.uuid();

/** Longest wait for the collab server to grant a lock the session just took. */
const LOCK_GRANT_WAIT_MS = 5000;

/**
 * One MCP client working in a project or global library for one user (12 · MCP server): an `agent_sessions` row,
 * a collab connection that shows the agent's avatar and carries its writes (recorded with
 * `actor_kind = 'agent'`), and the locks it holds, all under the session's identity.
 */
export class AgentSession {
  private readonly held = new Map<string, LockGrant>();
  /** Documents opened with `doc`, kept open for the session. */
  private readonly kept = new Set<string>();
  /** Reads and writes in progress per document; it closes when the last one ends. */
  private readonly using = new Map<string, number>();
  /** Acquisitions in flight; the end waits for them and releases what they got. */
  private readonly acquiring = new Set<Promise<unknown>>();
  private idleTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  /** Set first thing when the session starts ending: no acquisition is accepted after it. */
  private closing = false;
  private ending: Promise<void> | null = null;

  constructor(
    readonly id: string,
    readonly target: SessionTarget,
    readonly workspaceId: string,
    readonly actor: McpActor,
    /** The MCP client session it belongs to, when the client has one (legacy transport). */
    readonly mcpSessionId: string | null,
    /** OAuth: the access token row the session is bound to. */
    private tokenRowId: string | undefined,
    /** Shown in presence and lock badges: `<client name> · <user name>`. */
    readonly label: string,
    /** The project's root document (`docs.id`): boards, pages, tokens, components, snapshots. */
    readonly rootDocId: string,
    readonly sessionSecret: string,
    private readonly collab: AgentCollabClient,
    private readonly deps: Required<Pick<AgentSessionsOptions, "db" | "locks">> & {
      assertAvailable: () => Promise<void>;
      idleMs: number;
      heartbeatMs: number;
      log: SessionLog;
      onEnded: (session: AgentSession) => void;
    },
  ) {
    this.touch();
  }

  get ownerId() {
    return this.target.libraryId ?? this.target.projectId;
  }
  get libraryId() {
    return this.target.libraryId;
  }
  get projectId() {
    if (!this.target.projectId) throw new ForbiddenError("Project session required");
    return this.target.projectId;
  }
  get ended(): boolean {
    return this.closing;
  }

  /**
   * Binds the session to the access token of the latest call. An OAuth client that refreshed
   * presents a new token: the session follows it (its scopes, its expiry); without a refresh it
   * stays on the old token and loses access when that expires.
   */
  async rebind(actor: McpActor): Promise<void> {
    if (actor.credentialKind !== "oauth" || actor.tokenRowId === this.tokenRowId) return;
    if (actor.tokenRowId === undefined) return;
    await this.deps.db
      .update(agentSessions)
      .set({ tokenRowId: actor.tokenRowId })
      .where(and(eq(agentSessions.id, this.id), isNull(agentSessions.endedAt)));
    this.tokenRowId = actor.tokenRowId;
  }

  /** Records activity: the idle countdown restarts. */
  touch(): void {
    if (this.ended) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.end("idle"), this.deps.idleMs);
    this.idleTimer.unref();
  }

  /**
   * A document of the project, synced through the session's collab connection; it stays open
   * for the rest of the session.
   */
  doc(docId: string): Promise<Y.Doc> {
    this.kept.add(docId);
    return this.collab.open(docId);
  }

  /**
   * Runs `read` on a document of the project, then closes the document unless another read is
   * still on it or it was opened with `doc` (kept for the session).
   */
  async read<T>(docId: string, read: (doc: Y.Doc) => T): Promise<T> {
    return this.usingDocument(docId, async () => read(await this.collab.open(docId)));
  }

  private async usingDocument<T>(docId: string, operation: () => Promise<T>): Promise<T> {
    this.using.set(docId, (this.using.get(docId) ?? 0) + 1);
    try {
      return await operation();
    } finally {
      const left = (this.using.get(docId) ?? 1) - 1;
      if (left > 0) {
        this.using.set(docId, left);
      } else {
        this.using.delete(docId);
        if (!this.kept.has(docId)) this.collab.release(docId);
      }
    }
  }

  /** The project or library root, live, through the typed accessor. */
  async project(): Promise<ProjectDocAccessor> {
    return projectDoc(await this.doc(this.rootDocId));
  }

  // The restore sweep must wait for the collab acknowledgement, including for
  // root edits that have no source lock. An ended session can never write again.
  private async withWriter<T>(run: () => Promise<T>) {
    return this.deps.db.transaction(async (tx) => {
      const [active] = await tx
        .select({ id: agentSessions.id })
        .from(agentSessions)
        .where(and(eq(agentSessions.id, this.id), isNull(agentSessions.endedAt)))
        .for("share");
      if (!active || this.closing) throw new SessionEndedError();
      await this.deps.assertAvailable();
      return run();
    });
  }

  /**
   * Changes a document as the agent; resolves once the collab server acknowledged it. When the
   * server refuses the write (the lock on `objectId` was lost, or write access was), the local
   * copy is discarded and the call fails: `locked` with the current holder, or `conflict` when
   * nobody holds the lock any more.
   */
  async transact(
    docId: string,
    change: (doc: Y.Doc) => void,
    options: { objectId?: string; beforeChange?: () => Promise<void> } = {},
  ): Promise<void> {
    if (this.closing) throw new SessionEndedError();
    try {
      // The collab server grants a freshly taken lock to the open connection a moment later.
      const grantWaitMs =
        options.objectId !== undefined && this.held.has(options.objectId) ? LOCK_GRANT_WAIT_MS : 0;
      await this.usingDocument(docId, () =>
        this.withWriter(() =>
          this.collab.transact(docId, change, { grantWaitMs, beforeChange: options.beforeChange }),
        ),
      );
    } catch (error) {
      if (!(error instanceof WriteRefusedError)) throw error;
      const objectId = options.objectId;
      if (objectId === undefined) throw new ForbiddenError("The write was refused");
      const holder = await this.deps.locks.get(this.ownerId, objectId);
      if (holder !== null && holder.actorId !== this.id) {
        this.held.delete(objectId);
        throw new LockedError(holder.actorName, holder.since);
      }
      if (holder === null) {
        this.held.delete(objectId);
        throw new ConflictError("Lock expired or released");
      }
      throw new ForbiddenError("The write was refused");
    }
  }

  /**
   * Takes an object lock as the agent; `locked` with the holder's name when someone has it.
   * Needs the `lock` scope and edit permission on the target, both read again now.
   */
  async lock(objectId: string): Promise<LockGrant> {
    if (this.closing) throw new SessionEndedError();
    await this.assertMayLock();
    if (this.closing) throw new SessionEndedError();
    const pending = this.withWriter(() =>
      this.deps.locks.acquire(this.ownerId, objectId, {
        actorId: this.id,
        actorKind: "agent",
        actorName: this.label,
      }),
    );
    this.acquiring.add(pending);
    let grant: LockGrant;
    try {
      grant = await pending;
    } finally {
      this.acquiring.delete(pending);
    }
    if (this.closing) {
      // The session started ending meanwhile: give the lock back at once.
      await this.deps.locks.release(this.ownerId, objectId, this.id, grant.token);
      throw new SessionEndedError();
    }
    this.held.set(objectId, grant);
    this.heartbeatTimer ??= setInterval(() => void this.renewLocks(), this.deps.heartbeatMs);
    this.heartbeatTimer.unref();
    return grant;
  }

  async assertLock(objectId: string, grant: LockGrant) {
    await this.assertMayLock();
    await this.deps.locks.heartbeat(this.ownerId, objectId, this.id, grant.token);
    if (this.closing || this.held.get(objectId) !== grant)
      throw new ConflictError("Lock expired or released");
  }

  /** True when the session may still hold locks: live, `lock` scope, edit permission. */
  private async mayLock(): Promise<"yes" | "no" | "gone"> {
    const live = await findLiveAgentSession(this.deps.db, this.id);
    if (live === null) return "gone";
    if (live.libraryId) {
      if (live.libraryId !== this.libraryId) return "gone";
      return live.scopes.includes("lock") ? "yes" : "no";
    }
    return can(live.projectRole, "editProject") && live.scopes.includes("lock") ? "yes" : "no";
  }

  private async assertMayLock(): Promise<void> {
    const verdict = await this.mayLock();
    if (verdict === "gone") throw new ForbiddenError("No access to the session target");
    if (verdict === "no") {
      throw new ForbiddenError("Locking needs the lock scope and edit permission");
    }
  }

  async unlock(objectId: string): Promise<boolean> {
    const grant = this.held.get(objectId);
    if (!grant) return false;
    this.held.delete(objectId);
    try {
      return await this.deps.locks.release(this.ownerId, objectId, this.id, grant.token);
    } catch (error) {
      if (error instanceof LockedError || error instanceof ConflictError) return false;
      throw error;
    } finally {
      this.stopHeartbeatIfIdle();
    }
  }

  heldLocks(): string[] {
    return [...this.held.keys()];
  }

  /** Writes an audit entry for an action of the agent; the session leads to client and user. */
  async audit(
    action: AuditAction,
    target: string | null,
    meta: Record<string, unknown> = {},
  ): Promise<void> {
    await this.deps.db.insert(auditLog).values({
      workspaceId: this.workspaceId,
      actorId: this.id,
      actorKind: "agent",
      action,
      target,
      meta: {
        ...meta,
        ...this.target,
        userId: this.actor.userId,
        credentialId: this.actor.credentialId,
        clientName: this.actor.clientName,
      },
    });
  }

  /** Ends the session once: releases its locks, closes the connection, records the end. */
  end(reason: SessionEndReason): Promise<void> {
    this.closing = true;
    this.ending ??= this.finish(reason);
    return this.ending;
  }

  private async finish(reason: SessionEndReason): Promise<void> {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.deps.onEnded(this);
    this.collab.close();
    // In-flight acquisitions release what they got themselves (they see `closing`).
    await Promise.allSettled([...this.acquiring]);
    await this.releaseAll();
    await this.deps.db
      .update(agentSessions)
      .set({ endedAt: new Date() })
      .where(and(eq(agentSessions.id, this.id), isNull(agentSessions.endedAt)));
    await this.audit("agent.session_end", this.ownerId, { reason });
    this.deps.log({
      level: "info",
      message: "Agent session ended",
      agentSessionId: this.id,
      reason,
    });
  }

  private async releaseAll(): Promise<void> {
    const released = [...this.held.entries()];
    this.held.clear();
    const results = await Promise.allSettled(
      released.map(([objectId, grant]) =>
        this.deps.locks.release(this.ownerId, objectId, this.id, grant.token),
      ),
    );
    for (const result of results) {
      if (result.status === "rejected") {
        // The lock expires on its own once heartbeats stop.
        this.deps.log({
          level: "warn",
          message: "Agent session could not release a lock",
          agentSessionId: this.id,
          reason: String(result.reason),
        });
      }
    }
  }

  private async renewLocks(): Promise<void> {
    // Renewal needs the same permission as acquisition: locks go when it is lost.
    let verdict: Awaited<ReturnType<AgentSession["mayLock"]>>;
    try {
      verdict = await this.mayLock();
    } catch (error) {
      this.deps.log({
        level: "warn",
        message: "Agent session could not check its lock permission",
        agentSessionId: this.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (this.closing) return;
    if (verdict === "gone") {
      void this.end("access_lost");
      return;
    }
    if (verdict === "no") {
      this.deps.log({
        level: "warn",
        message: "Agent session lost the permission to lock; releasing its locks",
        agentSessionId: this.id,
      });
      await this.releaseAll();
      this.stopHeartbeatIfIdle();
      return;
    }
    for (const [objectId, grant] of [...this.held.entries()]) {
      try {
        await this.deps.locks.heartbeat(this.ownerId, objectId, this.id, grant.token);
      } catch (error) {
        // Expired or taken over (an admin's force release): the session no longer holds it.
        this.held.delete(objectId);
        this.deps.log({
          level: "warn",
          message: "Agent session lost a lock",
          agentSessionId: this.id,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.stopHeartbeatIfIdle();
  }

  private stopHeartbeatIfIdle(): void {
    if (this.held.size > 0 || !this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}

/**
 * The open agent sessions of this MCP process, one per credential, MCP client session and
 * project: two clients sharing a credential each get their own when the transport gives them a
 * session (legacy clients); clients of the stateless protocol are told apart by credential only
 * (an OAuth grant is one authorization of one client). A session lives from the first call that
 * works in its project until it has been idle for `idleMs`, its MCP client session ends, its
 * collab connection drops, access is lost, or the process shuts down.
 */
export class AgentSessions {
  private readonly open = new Map<string, Promise<AgentSession>>();
  private readonly idleMs: number;
  private readonly heartbeatMs: number;
  private readonly log: SessionLog;
  private readonly connect: (options: AgentCollabOptions) => Promise<AgentCollabClient>;

  constructor(private readonly options: AgentSessionsOptions) {
    this.idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.log = options.log ?? (() => undefined);
    this.connect = options.connect ?? ((collab) => AgentCollabClient.connect(collab));
  }

  private async assertAvailable(projectId: string | undefined) {
    if (projectId === undefined) return;
    if (await this.options.redis.exists(restoreKeys(this.options.redisPrefix).lock(projectId)))
      throw new ConflictError("Project restore in progress");
  }

  /** The caller's session in a project, started on first use. */
  async forProject(
    actor: McpActor,
    projectId: string,
    mcpSessionId: string | null = null,
    required: readonly McpScope[] = ["read"],
  ) {
    return this.forTarget(actor, { projectId }, mcpSessionId, required);
  }
  async forTarget(
    actor: McpActor,
    target: SessionTarget,
    mcpSessionId: string | null = null,
    required: readonly McpScope[] = ["read"],
  ) {
    if (target.libraryId && !actor.scopes.includes("library")) throw new ForbiddenError();
    await this.assertAvailable(target.projectId);
    const session = await this.openTarget(actor, target, mcpSessionId);
    const live = await findLiveAgentSession(this.options.db, session.id);
    if (
      !live ||
      live.userId !== actor.userId ||
      live.workspaceId !== actor.workspaceId ||
      live.projectId !== (target.projectId ?? null) ||
      live.libraryId !== (target.libraryId ?? null) ||
      !required.every((scope) => live.scopes.includes(scope))
    ) {
      if (!live) await session.end("access_lost");
      throw new ForbiddenError();
    }
    return session;
  }

  private async openTarget(
    actor: McpActor,
    target: SessionTarget,
    mcpSessionId: string | null = null,
  ): Promise<AgentSession> {
    const key = `${actor.credentialId}:${mcpSessionId ?? "-"}:${target.libraryId ? "library" : "project"}:${target.libraryId ?? target.projectId}`;
    let pending = this.open.get(key);
    if (pending) {
      const session = await pending.catch(() => null);
      if (session && !session.ended) {
        await session.rebind(actor);
        // Access events close live connections. Also cover missed events and a
        // new call racing delivery of the disconnect after a restore.
        const [row] = await this.options.db
          .select({ endedAt: agentSessions.endedAt })
          .from(agentSessions)
          .where(eq(agentSessions.id, session.id));
        if (row?.endedAt === null && !session.ended) {
          session.touch();
          return session;
        }
        await session.end("restore");
      }
      if (this.open.get(key) !== pending) return this.openTarget(actor, target, mcpSessionId);
      this.open.delete(key);
    }
    pending = this.start(actor, target, mcpSessionId, key);
    this.open.set(key, pending);
    pending.catch(() => {
      if (this.open.get(key) === pending) this.open.delete(key);
    });
    return pending;
  }

  /** Ends the sessions of an MCP client session that ended. */
  async endClientSession(mcpSessionId: string): Promise<void> {
    // Close ready connections without waiting for unrelated documents to finish syncing.
    await Promise.allSettled(
      [...this.open.values()].map(async (pending) => {
        const session = await pending;
        if (session.mcpSessionId === mcpSessionId) await session.end("client_closed");
      }),
    );
  }

  /** Ends every open session (process shutdown). */
  async closeAll(): Promise<void> {
    await Promise.allSettled(
      [...this.open.values()].map(async (pending) => (await pending).end("shutdown")),
    );
  }

  private async start(
    actor: McpActor,
    target: SessionTarget,
    mcpSessionId: string | null,
    key: string,
  ): Promise<AgentSession> {
    const { db } = this.options;
    const ownerId = target.libraryId ?? target.projectId;
    const owner = target.libraryId ? libraries : projects;
    if (!TargetId.safeParse(ownerId).success)
      throw new NotFoundError(target.libraryId ? "Library not found" : "Project not found");
    const [access] = await db
      .select({
        workspaceId: owner.workspaceId,
        ...(target.libraryId ? { docId: libraries.docId } : {}),
        workspaceRole: workspaceMembers.role,
        override: projectMembersOverride.role,
        userName: users.name,
        userEmail: users.email,
      })
      .from(owner)
      .innerJoin(users, eq(users.id, actor.userId))
      .leftJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, owner.workspaceId),
          eq(workspaceMembers.userId, actor.userId),
        ),
      )
      .leftJoin(
        projectMembersOverride,
        and(
          target.libraryId
            ? isNull(projectMembersOverride.projectId)
            : eq(projectMembersOverride.projectId, projects.id),
          eq(projectMembersOverride.userId, actor.userId),
        ),
      )
      .where(
        target.libraryId
          ? and(eq(libraries.id, ownerId), eq(libraries.scope, "workspace"))
          : eq(projects.id, ownerId),
      );
    if (!access)
      throw new NotFoundError(target.libraryId ? "Library not found" : "Project not found");
    if (access.workspaceId !== actor.workspaceId) {
      throw new ForbiddenError("The target is outside the credential's workspace");
    }
    const role = resolveProjectRole(access.workspaceRole, null, access.override);
    if (role === null || !can(role, target.libraryId ? "editGlobalLibrary" : "view"))
      throw new ForbiddenError("No access to the session target");
    const [root] = await db
      .select({ id: docs.id })
      .from(docs)
      .where(
        and(
          eq(docs.ownerId, ownerId),
          access.docId ? eq(docs.id, access.docId) : undefined,
          eq(docs.kind, target.libraryId ? "library" : "project"),
          isNull(docs.parentDocId),
        ),
      );
    if (!root)
      throw new NotFoundError(target.libraryId ? "Library not found" : "Project not found");

    const secret = generateAgentSessionSecret();
    const [row] = await db.transaction(async (tx) => {
      await tx.select({ id: owner.id }).from(owner).where(eq(owner.id, ownerId)).for("share");
      await this.assertAvailable(target.projectId);
      return tx
        .insert(agentSessions)
        .values({
          tokenId: actor.credentialKind === "api_token" ? actor.credentialId : null,
          grantId: actor.credentialKind === "oauth" ? actor.credentialId : null,
          tokenRowId: actor.credentialKind === "oauth" ? (actor.tokenRowId ?? null) : null,
          ...target,
          clientName: actor.clientName,
          secretHash: secret.hash,
        })
        .returning({ id: agentSessions.id });
    });
    if (!row) throw new Error("Agent session insert returned no row");
    const label = agentLabel(actor.clientName, presenceName(access.userName, access.userEmail));
    // Keep lock and audit ownership per session. Group avatars without publishing credential ids.
    const agentId = createHash("sha256")
      .update(`${root.id}:${actor.credentialKind}:${actor.credentialId}`)
      .digest("base64url");

    let session: AgentSession | null = null;
    // The connection can be lost before the session object exists.
    const early: { lost: string | null } = { lost: null };
    let collab: AgentCollabClient;
    try {
      collab = await this.connect({
        url: this.options.collab.url,
        agentToken: this.options.collab.agentToken,
        sessionId: row.id,
        agentId,
        sessionSecret: secret.secret,
        label,
        rootDocId: root.id,
        onLost: (reason) => {
          this.log({
            level: "warn",
            message: "Agent session lost collab",
            agentSessionId: row.id,
            reason,
          });
          if (session) void session.end("connection_lost");
          else early.lost = reason;
        },
      });
    } catch (error) {
      await db
        .update(agentSessions)
        .set({ endedAt: new Date() })
        .where(eq(agentSessions.id, row.id));
      throw error;
    }
    session = new AgentSession(
      row.id,
      target,
      access.workspaceId,
      { ...actor },
      mcpSessionId,
      actor.tokenRowId,
      label,
      root.id,
      secret.secret,
      collab,
      {
        db,
        locks: this.options.locks,
        assertAvailable: () => this.assertAvailable(target.projectId),
        idleMs: this.idleMs,
        heartbeatMs: this.heartbeatMs,
        log: this.log,
        onEnded: (ended) => {
          const current = this.open.get(key);
          if (current) {
            void current.then(
              (value) => {
                if (value === ended && this.open.get(key) === current) this.open.delete(key);
              },
              () => undefined, // openTarget evicts failed starts.
            );
          }
        },
      },
    );
    try {
      await session.audit("agent.session_start", ownerId);
    } catch (error) {
      // A failed start evicts the cache entry, so it must not leave a live avatar behind.
      await session.end("start_failed");
      throw error;
    }
    this.log({ level: "info", message: "Agent session started", agentSessionId: row.id });
    if (early.lost !== null) void session.end("connection_lost");
    return session;
  }
}
