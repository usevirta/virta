import { Inject, Injectable } from "@nestjs/common";
import { readImportAllowlist, type ImportOriginRule, type WorkspaceRole } from "@virta/schema";
import { workspaceMembers, workspaces, type Db } from "@virta/schema/db";
import { ConflictError, ForbiddenError } from "@virta/schema/errors";
import { sql, and, asc, eq } from "drizzle-orm";
import { AuditService, type AuditActorKind } from "../audit/audit.service";
import { DB } from "../db/db.module";
import { lockWorkspaceAsAdmin, memberRole, type Tx } from "./access";
import { slugify, withRandomSuffix } from "./slug";

export type WorkspaceDto = {
  id: string;
  name: string;
  slug: string;
  /** The caller's role in the workspace. */
  role: WorkspaceRole;
  createdAt: string;
  memberCount?: number;
};

/** The import origin allowlist of a workspace (14 · Security), managed by its admins. */
export type ImportOriginsDto = { origins: ImportOriginRule[] };

const MAX_SLUG_ATTEMPTS = 8;

type WorkspaceRow = typeof workspaces.$inferSelect;

function toDto(row: WorkspaceRow, role: WorkspaceRole): WorkspaceDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    role,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class WorkspacesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /**
   * Creates a workspace with the caller as its first admin. Without an explicit slug one is
   * derived from the name, retrying with a random suffix on collision; an explicit slug that
   * is taken is a conflict.
   */
  async create(
    userId: string,
    input: { name: string; slug?: string | undefined },
  ): Promise<WorkspaceDto> {
    return this.db.transaction(async (tx) => {
      const workspace = await this.insertWithUniqueSlug(tx, input.name, input.slug);
      await tx
        .insert(workspaceMembers)
        .values({ workspaceId: workspace.id, userId, role: "admin" });
      await this.audit.record(
        {
          workspaceId: workspace.id,
          actorId: userId,
          actorKind: "user",
          action: "workspace.create",
          target: workspace.id,
          meta: { name: workspace.name, slug: workspace.slug },
        },
        tx,
      );
      return toDto(workspace, "admin");
    });
  }

  async getForMember(workspaceId: string, userId: string): Promise<WorkspaceDto> {
    const [row] = await this.db
      .select({ workspace: workspaces, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      );
    if (!row) throw new ForbiddenError("Not a member of this workspace");
    return toDto(row.workspace, row.role);
  }

  async listForUser(userId: string): Promise<WorkspaceDto[]> {
    const rows = await this.db
      .select({
        workspace: workspaces,
        memberCount: sql<number>`(select count(*)::int from ${workspaceMembers} m where m.workspace_id = ${workspaces.id})`,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(asc(workspaces.name), asc(workspaces.id));
    return rows.map((row) => ({ ...toDto(row.workspace, row.role), memberCount: row.memberCount }));
  }

  async rename(
    workspaceId: string,
    userId: string,
    name: string,
    actorKind: AuditActorKind = "user",
  ): Promise<WorkspaceDto> {
    return this.db.transaction(async (tx) => {
      const current = await lockWorkspaceAsAdmin(tx, workspaceId, userId);
      const [updated] = await tx
        .update(workspaces)
        .set({ name })
        .where(eq(workspaces.id, workspaceId))
        .returning();
      if (!updated) throw new Error("Workspace vanished while locked");
      if (current.name !== name) {
        await this.audit.record(
          {
            workspaceId,
            actorId: userId,
            actorKind,
            action: "workspace.update",
            target: workspaceId,
            meta: { from: { name: current.name }, to: { name } },
          },
          tx,
        );
      }
      return toDto(updated, current.role);
    });
  }

  async importOrigins(workspaceId: string, userId: string): Promise<ImportOriginsDto> {
    const role = await memberRole(this.db, workspaceId, userId);
    if (role === null) throw new ForbiddenError("Not a member of this workspace");
    const [row] = await this.db
      .select({ settings: workspaces.settings })
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    return { origins: readImportAllowlist(row?.settings) };
  }

  /**
   * Replaces the allowlist (admins only), sorted by origin so the frames' CSP is the same for
   * the same list. Other settings stay as they are.
   */
  async setImportOrigins(
    workspaceId: string,
    userId: string,
    origins: readonly ImportOriginRule[],
  ): Promise<ImportOriginsDto> {
    const next = [...origins]
      .map(({ origin, allowConnect }) => ({ origin, allowConnect }))
      .sort((a, b) => (a.origin < b.origin ? -1 : a.origin > b.origin ? 1 : 0));
    return this.db.transaction(async (tx) => {
      await lockWorkspaceAsAdmin(tx, workspaceId, userId);
      const [row] = await tx
        .select({ settings: workspaces.settings })
        .from(workspaces)
        .where(eq(workspaces.id, workspaceId));
      const settings: unknown = row?.settings;
      const current = readImportAllowlist(settings);
      const kept =
        settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
      await tx
        .update(workspaces)
        .set({ settings: { ...kept, importOrigins: next } })
        .where(eq(workspaces.id, workspaceId));
      if (JSON.stringify(current) !== JSON.stringify(next)) {
        await this.audit.record(
          {
            workspaceId,
            actorId: userId,
            actorKind: "user",
            action: "workspace.update",
            target: workspaceId,
            meta: { from: { importOrigins: current }, to: { importOrigins: next } },
          },
          tx,
        );
      }
      return { origins: next };
    });
  }

  private async insertWithUniqueSlug(
    tx: Tx,
    name: string,
    explicit: string | undefined,
  ): Promise<WorkspaceRow> {
    const base = explicit ?? slugify(name);
    for (let attempt = 0; attempt < (explicit ? 1 : MAX_SLUG_ATTEMPTS); attempt++) {
      const slug = attempt === 0 ? base : withRandomSuffix(base);
      const [row] = await tx
        .insert(workspaces)
        .values({ name, slug })
        .onConflictDoNothing({ target: workspaces.slug })
        .returning();
      if (row) return row;
    }
    throw new ConflictError(
      explicit ? "Workspace slug already taken" : "Could not allocate a unique workspace slug",
    );
  }
}
