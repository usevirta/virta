import {
  docs,
  libraries,
  notifications,
  projectGuests,
  projects,
  users,
  workspaceMembers,
  workspaces,
  type Db,
} from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { WorkspacesService } from "../workspaces/workspaces.service";

export const slug = "virta-demo";
export const people = {
  admin: "maya@virta-demo.test",
  editor: "theo@virta-demo.test",
  viewer: "rosa@virta-demo.test",
  guest: "sam@virta-demo.test",
  lea: "lea@virta-demo.test",
  nico: "nico@virta-demo.test",
  ines: "ines@virta-demo.test",
};

export function assertDemoOwnership(
  settings: unknown,
  admin: string,
  allowed: string[],
  members: { role: string; userId: string }[],
  guests: { userId: string }[],
  owners: { createdBy: string }[],
) {
  if (
    !settings ||
    typeof settings !== "object" ||
    !("demoOwner" in settings) ||
    settings.demoOwner !== admin ||
    !members.some((m) => m.role === "admin" && m.userId === admin) ||
    [...members, ...guests].some((m) => !allowed.includes(m.userId)) ||
    owners.some((p) => !allowed.includes(p.createdBy))
  ) {
    throw new ConflictError(
      "Refusing to replace an unrecognized workspace or non-demo memberships",
    );
  }
}

// Only the development CLI can reset a workspace. Keep users and audit history intact.
export class DemoWorkspaceService {
  constructor(
    private readonly db: Db,
    private readonly workspacesService: WorkspacesService,
  ) {}
  async recreate(admin: string) {
    await this.db.transaction(async (tx) => {
      const [old] = await tx
        .select()
        .from(workspaces)
        .where(eq(workspaces.slug, slug))
        .for("update");
      if (!old) return;
      const members = await tx
        .select()
        .from(workspaceMembers)
        .where(eq(workspaceMembers.workspaceId, old.id))
        .for("update");
      const owners = await tx
        .select()
        .from(projects)
        .where(eq(projects.workspaceId, old.id))
        .for("update");
      const ids = owners.map((p) => p.id);
      const guests = await tx
        .select()
        .from(projectGuests)
        .where(inArray(projectGuests.projectId, ids))
        .for("update");
      const accounts = await tx
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.email, Object.values(people)));
      const allowed = accounts.map((a) => a.id);
      assertDemoOwnership(old.settings, admin, allowed, members, guests, owners);
      const libs = await tx
        .select({ id: libraries.id })
        .from(libraries)
        .where(eq(libraries.workspaceId, old.id));
      await tx
        .delete(notifications)
        .where(
          and(
            inArray(notifications.userId, allowed),
            inArray(sql<string>`${notifications.payload}->>'projectId'`, ids),
          ),
        );
      await tx.delete(workspaces).where(eq(workspaces.id, old.id));
      // Polymorphic owners lack a foreign key. Delete just these roots after version pins cascade.
      await tx.delete(docs).where(and(eq(docs.kind, "project"), inArray(docs.ownerId, ids)));
      await tx.delete(docs).where(
        and(
          eq(docs.kind, "library"),
          inArray(
            docs.ownerId,
            libs.map((l) => l.id),
          ),
        ),
      );
    });
    const workspace = await this.workspacesService.create(admin, { slug, name: "Studio North" });
    await this.db
      .update(workspaces)
      .set({ settings: { demoOwner: admin } })
      .where(eq(workspaces.id, workspace.id));
    return workspace.id;
  }
}
