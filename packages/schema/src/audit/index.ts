/**
 * Audited actions, shared by api, collab, mcp and worker. Names are `<area>.<verb>`.
 * Later milestones extend this list; the audit_log.action column stays free text so old
 * rows survive removals.
 */
export const AUDIT_ACTIONS = [
  "workspace.create",
  "workspace.update",
  "workspace.delete",
  "project.create",
  "project.rename",
  "project.archive",
  "project.unarchive",
  "member.invite",
  "member.role_change",
  "member.remove",
  "permission.project_override_set",
  "permission.project_override_clear",
  "permission.guest_invite",
  "permission.guest_change",
  "permission.guest_revoke",
  "export.create",
  "git.connect",
  "git.disconnect",
  "git.sync",
  "agent.token_create",
  "agent.token_revoke",
  "agent.action",
  "agent.session_start",
  "agent.session_end",
  "lock.force_release",
  "version.create",
  "version.rename",
  "version.delete",
  "version.restore",
  "library.create",
  "library.rename",
  "library.delete",
  "library.publish",
  "library.copy",
  "library.link",
  "library.unlink",
  "library.update",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
