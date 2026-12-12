import { agentInputs } from "@virta/schema";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";

export function registerLibraryReads(registry: ToolRegistry, deps: AgentApi) {
  for (const [name, title, description] of [
    [
      "library.list",
      "List libraries",
      "Workspace libraries and visible project counts. Draft status is null without library access.",
    ],
    [
      "library.get",
      "Get library",
      "Include published versions or draft changes. Changes require library scope and global library edit rights.",
    ],
    [
      "library.updates",
      "Inspect library updates",
      "Compare the linked published components with the latest release and count instances.",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        annotations: { openWorldHint: false, readOnlyHint: true, destructiveHint: false },
        input: agentInputs[name],
        permission: "read",
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
}
