import { GUEST_PERMISSIONS, PROJECT_OVERRIDE_ROLES, PROJECT_ROLES } from "@virta/schema";
import { z } from "zod";

export const ProjectSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  slug: z.string(),
  /** `docs.id` of the root document; the collab document name is built from it. */
  rootDocId: z.uuid(),
  /** The caller's resolved role on this project. */
  role: z.enum(PROJECT_ROLES),
  createdAt: z.string(),
  archivedAt: z.string().nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;
export const StarSchema = z.object({ starred: z.boolean() });
const HomeProjectSchema = ProjectSchema.extend({
  mine: z.boolean().default(false),
  starred: z.boolean().default(false),
  lastOpenedAt: z.string().nullable().default(null),
  editedAt: z.string().optional(),
  frameCount: z.number().default(0),
  coverFrameId: z.string().nullable().default(null),
  restricted: z.boolean().default(false),
  guestCount: z.number().default(0),
  editors: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
});
export type HomeProject = z.infer<typeof HomeProjectSchema>;
export const ProjectListSchema = z.array(HomeProjectSchema);

export const PROJECT_NAME_MAX = 80;

/** A guest of one project (`GET /projects/:id/guests`). */
export const GuestSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  avatarAssetId: z.string().nullable(),
  permission: z.enum(GUEST_PERMISSIONS),
});
export type Guest = z.infer<typeof GuestSchema>;
export const GuestListSchema = z.array(GuestSchema);

export function projectPath(projectId: string): string {
  return `/p/${projectId}`;
}

/** A per-project restriction of a workspace member (`GET /projects/:id/overrides`). */
export const OverrideSchema = z.object({
  userId: z.string(),
  role: z.enum(PROJECT_OVERRIDE_ROLES),
});
export const OverrideListSchema = z.array(OverrideSchema);
