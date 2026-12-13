import { agentInputs } from "@virta/schema";
import { z } from "zod";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { projectTokens } from "./tokens";

export function registerLibraryReads(registry: ToolRegistry, deps: AgentApi) {
  registry.register(
    defineTool({
      name: "library.get",
      title: "Get library",
      description:
        "Include versions or changes. Pass versionId for the changes in that publication. Set draft to true to also read live library content and tokens with library scope.",
      input: agentInputs["library.get"].extend({ draft: z.boolean().optional() }),
      permission: "read",
      draftTarget: "explicit",
      annotations: { openWorldHint: false, readOnlyHint: true, destructiveHint: false },
      handler: async ({ draft, ...input }, ctx) => {
        const summary = await workspaceApi(deps, ctx, "library.get", input);
        if (!draft) return jsonResult(summary);
        const root = await (await ctx.session({ libraryId: input.libraryId })).project();
        return jsonResult({
          ...summary,
          draft: { ...root.library.toJSON(), tokens: projectTokens(root) },
        });
      },
    }),
  );
  for (const [name, title, description] of [
    [
      "library.list",
      "List libraries",
      "Workspace libraries and visible project counts. Draft status is null without library access.",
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
