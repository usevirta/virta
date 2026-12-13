import { WORKSPACE_ROLES } from "@virta/schema";
import { z } from "zod";

export const WorkspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  role: z.enum(WORKSPACE_ROLES),
  memberCount: z.number().optional(),
  createdAt: z.string(),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;
export const WorkspaceListSchema = z.array(WorkspaceSchema);

export const MemberSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string(),
  avatarAssetId: z.string().nullable(),
  role: z.enum(WORKSPACE_ROLES),
});
export type Member = z.infer<typeof MemberSchema>;
export const MemberListSchema = z.array(MemberSchema);

export const WORKSPACE_NAME_MAX = 80;
