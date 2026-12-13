import { Inject, Injectable } from "@nestjs/common";
import { can, resolveProjectRole, type AuditAction } from "@virta/schema";
import { auditLog, projectGuests, projects, workspaceMembers, type Db } from "@virta/schema/db";
import { ForbiddenError, ValidationError } from "@virta/schema/errors";
import { and, desc, eq, sql } from "drizzle-orm";
import { DB } from "../db/db.module";

export type AuditActorKind = "user" | "agent";

export type AuditRecordInput = {
  workspaceId: string;
  actorId: string | null;
  actorKind: AuditActorKind;
  action: AuditAction;
  target?: string | null;
  meta?: Record<string, unknown>;
};

export type AuditEntry = {
  id: number;
  workspaceId: string;
  actorId: string | null;
  actorKind: AuditActorKind;
  action: string;
  target: string | null;
  meta: Record<string, unknown>;
  createdAt: Date;
};

export type AuditPage = { items: AuditEntry[]; nextCursor: string | null };

export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 100;

const REDACTED = "[redacted]";
const SECRET_KEY =
  /secret|password|passwd|authorization|credential|api[-_]?key|private[-_]?key|^token$|access[-_]?token|refresh[-_]?token/i;

/** Replaces the value of secret-looking keys, at any depth, so they never reach the log. */
export function redactMeta(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactMeta);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        SECRET_KEY.test(key) ? REDACTED : redactMeta(inner),
      ]),
    );
  }
  return value;
}

type Cursor = { ts: string; id: number };

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/** Returns null when the cursor is malformed. */
export function decodeCursor(raw: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    const { ts, id } = parsed as Partial<Cursor>;
    const validTs = typeof ts === "string" && /^[0-9: .+\-T]{10,40}$/.test(ts);
    return validTs && Number.isSafeInteger(id) ? { ts, id: id as number } : null;
  } catch {
    return null;
  }
}

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Pass a transaction as `executor` to make the row commit or roll back with the audited change. */
  async record(input: AuditRecordInput, executor: Pick<Db, "insert"> = this.db): Promise<void> {
    await executor.insert(auditLog).values({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      actorKind: input.actorKind,
      action: input.action,
      target: input.target ?? null,
      meta: redactMeta(input.meta ?? {}) as Record<string, unknown>,
    });
  }

  /** One entry per workspace, including guest-only access across multiple projects. */
  async recordOidcLogin(userId: string): Promise<void> {
    const action: AuditAction = "auth.login";
    await this.db.execute(sql`
      insert into ${auditLog} (workspace_id, actor_id, actor_kind, action, meta)
      select workspace_id, ${userId}, 'user', ${action}, '{"method":"oidc"}'::jsonb
      from (
        select ${workspaceMembers.workspaceId} from ${workspaceMembers}
        where ${workspaceMembers.userId} = ${userId}
        union
        select ${projects.workspaceId} from ${projects}
        join ${projectGuests} on ${projectGuests.projectId} = ${projects.id}
        where ${projectGuests.userId} = ${userId}
      ) as memberships
    `);
  }

  /** Newest first, keyset-paginated on (created_at, id). Workspace admins only. */
  async listForAdmin(
    workspaceId: string,
    userId: string,
    query: {
      limit: number;
      cursor?: string | undefined;
      action?: string | undefined;
      actorId?: string | undefined;
    },
  ): Promise<AuditPage> {
    await this.assertAdmin(workspaceId, userId);

    const cursor = query.cursor === undefined ? null : decodeCursor(query.cursor);
    if (query.cursor !== undefined && cursor === null) {
      throw new ValidationError([
        { path: ["cursor"], code: "invalid_cursor", message: "Invalid cursor" },
      ]);
    }

    const after = cursor
      ? sql`(${auditLog.createdAt}, ${auditLog.id}) < (${cursor.ts}::timestamptz, ${cursor.id})`
      : undefined;

    const rows = await this.db
      .select({
        row: auditLog,
        cursorTs: sql<string>`${auditLog.createdAt}::text`,
      })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.workspaceId, workspaceId),
          query.action ? eq(auditLog.action, query.action) : undefined,
          query.actorId ? eq(auditLog.actorId, query.actorId) : undefined,
          after,
        ),
      )
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(query.limit + 1);

    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > query.limit && last
        ? encodeCursor({ ts: last.cursorTs, id: last.row.id })
        : null;
    return { items: page.map((r) => r.row), nextCursor };
  }

  private async assertAdmin(workspaceId: string, userId: string): Promise<void> {
    const [member] = await this.db
      .select({ role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      )
      .limit(1);
    const role = member ? resolveProjectRole(member.role, null, null) : null;
    if (role === null || !can(role, "manageMembers")) {
      throw new ForbiddenError("Workspace admin role required");
    }
  }
}
