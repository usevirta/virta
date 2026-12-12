import { agentInputs } from "@virta/schema";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";

export function registerLibraryWrites(registry: ToolRegistry, deps: AgentApi) {
  for (const [name, title, description] of [
    ["library.link", "Link library", "Link a library at its latest published version."],
    [
      "library.unlink",
      "Unlink library",
      "Disconnect the library. Existing instances lose their masters.",
    ],
    [
      "library.pin",
      "Pin library version",
      "Select a published version or pass null to follow future releases. Clears individual component pins.",
    ],
    [
      "library.acceptUpdate",
      "Accept component update",
      "Apply the latest published component, rewriting renamed instance tags. Removed masters stop rendering.",
    ],
    [
      "library.copy",
      "Copy library",
      "Preview counts with preview true. Otherwise copy a published version to a new local prefix. With replace true, rewrite instances and unlink the original.",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        annotations: {
          openWorldHint: false,
          readOnlyHint: false,
          destructiveHint: name !== "library.link" && name !== "library.pin",
          idempotentHint: name === "library.pin",
        },
        input: agentInputs[name],
        permission: "write",
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
}
