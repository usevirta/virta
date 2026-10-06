import { Inject, Injectable } from "@nestjs/common";
import { type WorkspaceRole } from "@virta/schema";
import { workspaceMembers, workspaces, type Db } from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import { asc, eq } from "drizzle-orm";
import { AuditService } from "../audit/audit.service";
import { DB } from "../db/db.module";
import { lockWorkspaceAsAdmin, type Tx } from "./access";
import { slugify, withRandomSuffix } from "./slug";

export type WorkspaceDto = {
  id: string;
  name: string;
  slug: string;
  /** The caller's role in the workspace. */
  role: WorkspaceRole;
  createdAt: string;
};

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

  async listForUser(userId: string): Promise<WorkspaceDto[]> {
    const rows = await this.db
      .select({ workspace: workspaces, role: workspaceMembers.role })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(asc(workspaces.name), asc(workspaces.id));
    return rows.map((row) => toDto(row.workspace, row.role));
  }

  async rename(workspaceId: string, userId: string, name: string): Promise<WorkspaceDto> {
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
            actorKind: "user",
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
