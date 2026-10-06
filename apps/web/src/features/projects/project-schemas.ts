import { PROJECT_ROLES } from "@virta/schema";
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
export const ProjectListSchema = z.array(ProjectSchema);

export const PROJECT_NAME_MAX = 80;

export function projectPath(projectId: string): string {
  return `/p/${projectId}`;
}
