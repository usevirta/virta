import { z } from "zod";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "./common";

export function registerVersionWrites(registry: ToolRegistry, deps: AgentApi) {
  const { post } = agentApi(deps, "agent-actions");
  registry.register(
    defineTool({
      name: "version.create",
      title: "Create named version",
      description: "Capture the project and its sources as a named version.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({
        projectId: ProjectIdInput,
        name: z.string().trim().min(1).max(160),
        description: z.string().trim().max(4000).optional(),
      }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        const { id } = await post(
          await session(projectId),
          signal,
          "version.create",
          input,
          z.object({ id: z.uuid() }),
        );
        return jsonResult({ versionId: id });
      },
    }),
  );
}
