import { z } from "zod";
import { GUEST_PERMISSIONS, PROJECT_OVERRIDE_ROLES, WORKSPACE_ROLES } from "./permissions";

export const SLUG_MAX_LENGTH = 48;
export const SlugSchema = z
  .string()
  .min(1)
  .max(SLUG_MAX_LENGTH)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits and single hyphens");

const email = z.email().max(254);
const permission = z.enum(GUEST_PERMISSIONS);
const role = z.enum(WORKSPACE_ROLES);
const name = z.string().trim().min(1).max(80);
export const RenameBody = z.strictObject({ name });
export const CreateProjectBody = RenameBody.extend({ slug: SlugSchema.optional() });
export const ChangeGuestBody = z.strictObject({ permission });
export const InviteGuestBody = ChangeGuestBody.extend({ email });
export const SetOverrideBody = z.strictObject({ role: z.enum(PROJECT_OVERRIDE_ROLES) });
export const ChangeRoleBody = z.strictObject({ role });
export const AddMemberBody = ChangeRoleBody.extend({ email });

const project = z.strictObject({ projectId: z.uuid() });
const target = z.strictObject({ userId: z.uuid() });
const projectTarget = project.extend(target.shape);
const archive = z.strictObject({ archived: z.boolean() });
export const accessInputs = {
  "project.create": CreateProjectBody,
  "project.update": project.extend(RenameBody.shape),
  "project.archive": project.extend(archive.shape),
  "guest.list": project,
  "guest.invite": project
    .extend(InviteGuestBody.shape)
    .extend({ permission: permission.default("comment") }),
  "guest.update": projectTarget.extend(ChangeGuestBody.shape),
  "guest.remove": projectTarget,
  "override.list": project,
  "override.set": projectTarget.extend(SetOverrideBody.shape),
  "override.remove": projectTarget,
  "workspace.rename": RenameBody,
  "member.add": AddMemberBody.extend({ role: role.default("editor") }),
  "member.setRole": target.extend(ChangeRoleBody.shape),
  "member.remove": target.extend({ confirm: z.literal(true) }),
};

const renamed = z.strictObject({ id: z.uuid(), name: z.string() });
const guest = target.extend({
  email: z.string(),
  name: z.string(),
  avatarAssetId: z.uuid().nullable(),
  permission,
});
const override = target.extend(SetOverrideBody.shape);
const removed = z.strictObject({ removed: z.boolean() });
export const accessOutputs = {
  "project.create": project.extend({ slug: z.string() }),
  "project.update": renamed,
  "project.archive": archive,
  "guest.list": z.strictObject({ guests: z.array(guest) }),
  "guest.invite": target.extend({ permission, invited: z.boolean() }),
  "guest.update": guest,
  "guest.remove": removed,
  "override.list": z.strictObject({ overrides: z.array(override) }),
  "override.set": override,
  "override.remove": removed,
  "workspace.rename": renamed,
  "member.add": target.extend({ role, invited: z.boolean() }),
  "member.setRole": target.extend({ role }),
  "member.remove": removed,
};
