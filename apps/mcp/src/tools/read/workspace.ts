import { agentInputs } from "@virta/schema";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { defineTool, type ToolRegistry } from "../registry";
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
}
