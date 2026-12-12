import { agentInputs } from "@virta/schema";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";

export function registerLibraryWrites(registry: ToolRegistry, deps: AgentApi) {
  for (const [name, title, description] of [
    [
      "library.create",
      "Create library",
      "Create a shared workspace library with a unique tag prefix.",
    ],
    ["library.update", "Rename library", "Rename a workspace library."],
    [
      "library.delete",
      "Delete library",
      "Permanently delete an unlinked library and its versions.",
    ],
    [
      "library.publish",
      "Publish library",
      "Release the current draft to projects following this library. Unchanged drafts return conflict.",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        permission: name === "library.publish" ? "libraryPublish" : "library",
        annotations: {
          readOnlyHint: false,
          openWorldHint: name === "library.publish",
          destructiveHint: name === "library.delete",
          idempotentHint: false,
        },
        input: agentInputs[name],
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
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
