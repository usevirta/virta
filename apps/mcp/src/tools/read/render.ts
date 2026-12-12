import { ConflictError } from "@virta/schema/errors";
import { boardTarget, pageTarget, renderResult, RENDER_TIMEOUT_MS } from "@virta/schema/queues";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { defineTool, type ToolRegistry } from "../registry";
import { jsonResult, ProjectIdInput } from "./common";
import type { AgentSession } from "../../session/agent-session";

export function registerRenderTools(registry: ToolRegistry, deps: AgentApi) {
  for (const [name, target, description] of [
    [
      "page.render",
      pageTarget,
      "PNG of a page after optional snapshot replay at the given viewport (1–4096 px per side).",
    ],
    [
      "page.dom",
      pageTarget,
      "Inspect up to 1000 data-vid elements after optional snapshot replay. Parent indexes refer to the nearest identified ancestor. Rects are viewport CSS pixels.",
    ],
    [
      "board.render",
      boardTarget,
      "PNG of a board crop. Supply either area in board units or nodeId for its bounds. Large crops scale to fit 4096 px.",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title: name,
        description,
        permission: "read",
        annotations: { readOnlyHint: true },
        input: target.safeExtend({ projectId: ProjectIdInput }),
        handler: async ({ projectId, ...args }, ctx) => {
          const agent = await ctx.session(projectId);
          return renderContent(deps, agent, ctx.signal, name, args);
        },
      }),
    );
  }
}

export async function renderContent(
  deps: AgentApi,
  agent: AgentSession,
  signal: AbortSignal,
  name: "board.render" | "page.render" | "page.dom",
  args: Record<string, unknown>,
) {
  const api = agentApi(deps, "agent-actions");
  const timeout = AbortSignal.timeout(RENDER_TIMEOUT_MS + 2000);
  try {
    const result = await api.post(
      agent,
      AbortSignal.any([signal, timeout]),
      "render",
      { kind: name, ...args },
      renderResult,
    );
    if ("png" in result && name !== "page.dom")
      return {
        content: [{ type: "image" as const, mimeType: "image/png", data: result.png }],
      };
    if ("nodes" in result && name === "page.dom") return jsonResult(result);
    throw new ConflictError("Unexpected render response");
  } catch (error) {
    if (timeout.aborted) throw new ConflictError("Render timed out", { reason: "render_timeout" });
    throw error;
  }
}
