import { agentInputs } from "@virta/schema";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "../write/common";
import { CursorInput, encodeCursor, jsonResult, paging } from "./common";

const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
export function registerWorkspaceTools(registry: ToolRegistry, deps: AgentApi) {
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
          : "Members of this workspace with names, email addresses and roles, ordered by user ID.",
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
