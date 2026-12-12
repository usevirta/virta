import { setTimeout as delay } from "node:timers/promises";
import { agentInputs, versionFields } from "@virta/schema";
import { z } from "zod";
import { toErrorPayload } from "../../errors";
import { agentApi, workspaceApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "./common";

export function registerVersionWrites(registry: ToolRegistry, deps: AgentApi) {
  for (const [name, title, description, permission, destructive] of [
    [
      "version.update",
      "Update named version",
      "Update the name, description, or both. Use null to clear the description.",
      "write",
      false,
    ],
    [
      "version.delete",
      "Delete named version",
      "Confirm deletion with the user before setting confirm to true.",
      "write",
      true,
    ],
    [
      "lock.request",
      "Request or answer control",
      "Request control as the credential owner, cancel your request, or accept or decline as the user holding the lock. Supply requesterId for answers.",
      "lock",
      false,
    ],
    [
      "lock.forceRelease",
      "Force release a lock",
      "Administrator override. Confirm with the user before setting confirm to true.",
      "members",
      true,
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        permission,
        annotations: writeHints(destructive),
        input: agentInputs[name],
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
  registry.register(
    defineTool({
      name: "version.restore",
      title: "Restore a version",
      description:
        "Confirm with the user before restoring. Generate one requestId UUID per restore and reuse it on retries. Restoring saves a safety version. Changes invalidate project agent sessions. Waits by default. Poll version.restoreStatus if still pending.",
      permission: "write",
      annotations: writeHints(true),
      input: agentInputs["version.restore"].extend({ wait: z.boolean().default(true) }),
      handler: async ({ wait, ...input }, ctx) => {
        const { requestId } = input;
        try {
          await workspaceApi(deps, ctx, "version.restore", input);
          if (wait) {
            const until = Date.now() + 25_000;
            do {
              const outcome = await workspaceApi(deps, ctx, "version.restoreStatus", {
                projectId: input.projectId,
                requestId,
              });
              if (outcome.status !== "pending") return jsonResult(outcome);
              await delay(1000, undefined, { signal: ctx.signal });
            } while (Date.now() < until);
          }
          return jsonResult({ requestId, status: "pending" });
        } catch (error) {
          return {
            ...jsonResult({ ...toErrorPayload(error, "version.restore"), requestId }),
            isError: true,
          };
        }
      },
    }),
  );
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
        ...versionFields.shape,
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
