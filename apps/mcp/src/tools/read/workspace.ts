import { agentInputs } from "@virta/schema";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "../write/common";
import { CursorInput, encodeCursor, jsonResult, paging } from "./common";

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
export function registerWorkspaceTools(registry: ToolRegistry, deps: AgentApi) {
  for (const [name, permission, title, description] of [
    [
      "project.create",
      "projects",
      "Create project",
      "Create a project with an initial board and optional unique slug.",
    ],
    ["project.update", "projects", "Rename project", "Change the project name and keep its slug."],
    [
      "project.archive",
      "projects",
      "Archive or reopen project",
      "Archive a project or restore it by setting archived to false.",
    ],
    ["guest.list", "guests", "List guests", "List project guests and their permissions."],
    [
      "guest.invite",
      "guests",
      "Invite guest",
      "Invite someone outside the workspace by email. Permission defaults to comment.",
    ],
    [
      "guest.update",
      "guests",
      "Change guest permission",
      "Change an existing guest’s access to this project.",
    ],
    ["guest.remove", "guests", "Remove guest", "Revoke a guest invitation to this project."],
    [
      "override.list",
      "overrides",
      "List project restrictions",
      "List members with project role overrides.",
    ],
    [
      "override.set",
      "overrides",
      "Restrict project access",
      "Restrict another member to a role below their workspace role on this project.",
    ],
    [
      "override.remove",
      "overrides",
      "Clear project restriction",
      "Restore another member’s workspace role on this project.",
    ],
    [
      "workspace.rename",
      "members",
      "Rename workspace",
      "Change the name of the credential’s workspace.",
    ],
    [
      "member.add",
      "members",
      "Invite member",
      "Invite a workspace member by email. Role defaults to editor.",
    ],
    [
      "member.resend",
      "members",
      "Resend invitation",
      "Send another link for a pending invitation from member.list.",
    ],
    ["member.setRole", "members", "Change member role", "Change another member’s workspace role."],
    [
      "member.remove",
      "members",
      "Remove member",
      "Remove another workspace member. Supply inviteId to revoke only a still-pending invitation. Set confirm to true only after the user confirms removal.",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        permission,
        title,
        description,
        input: agentInputs[name],
        annotations:
          name === "guest.list" || name === "override.list"
            ? annotations
            : {
                ...writeHints(name === "guest.remove" || name === "member.remove"),
                idempotentHint: name === "project.archive",
                openWorldHint:
                  name === "guest.invite" || name === "member.add" || name === "member.resend",
              },
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
  for (const [name, title, description] of [
    [
      "session.whoami",
      "Identify caller",
      "Credential owner, workspace, role, effective scopes and client. Project restrictions may narrow these scopes.",
    ],
    [
      "workspace.get",
      "Get workspace",
      "Workspace details, membership role, import origin allowlist and limits.",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        annotations,
        input: agentInputs[name],
        permission: "read",
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
  for (const name of ["member.list", "audit.list"] as const) {
    const audit = name === "audit.list";
    registry.register(
      defineTool({
        name,
        title: audit ? "List audit entries" : "List workspace members",
        description: audit
          ? "Workspace audit entries, newest first. Filter by action and actor ID. Requires admin access."
          : "Members of this workspace with names, email addresses and roles, ordered by user ID. Set includeDirectory for active projects, activity, agents and pending invitations.",
        annotations,
        permission: audit ? "members" : "read",
        input: (audit ? agentInputs["audit.list"] : agentInputs["member.list"]).extend({
          cursor: CursorInput.optional(),
        }),
        handler: async ({ cursor, limit, ...filters }, ctx) => {
          const scope = [ctx.actor.workspaceId, filters];
          const { after } = paging(name, scope, { cursor, limit });
          const result = await workspaceApi(deps, ctx, name, {
            ...filters,
            limit,
            cursor: after ?? undefined,
          });
          return jsonResult({
            ...result,
            nextCursor: result.nextCursor ? encodeCursor(name, scope, result.nextCursor) : null,
          });
        },
      }),
    );
  }
  for (const [name, title, description, readOnly, destructive] of [
    [
      "notification.list",
      "List notifications",
      "List your notifications, optionally only unread items, with the unread count.",
      true,
      false,
    ],
    [
      "notification.read",
      "Mark notifications read",
      "Mark one notification by id or all your notifications read.",
      false,
      false,
    ],
    [
      "preferences.get",
      "Get preferences",
      "Read your locale, interface preferences and notification settings.",
      true,
      false,
    ],
    [
      "preferences.update",
      "Update preferences",
      "Change your locale, interface preferences or notification settings.",
      false,
      false,
    ],
    [
      "shareLink.list",
      "List share links",
      "List project links without tokens or passwords.",
      true,
      false,
    ],
    [
      "shareLink.create",
      "Create share link",
      "Share project access. Prototype selects the landing view. Anonymous access is off by default.",
      false,
      false,
    ],
    [
      "shareLink.revoke",
      "Revoke share link",
      "Revoke a project share link and its sessions.",
      false,
      true,
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        input: agentInputs[name],
        permission: name.startsWith("shareLink.") ? "shareLinks" : "read",
        annotations: readOnly
          ? annotations
          : { ...writeHints(destructive), openWorldHint: name === "shareLink.create" },
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
}
