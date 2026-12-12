import { agentInputs, GitSettings } from "@virta/schema";
import { z } from "zod";
import { workspaceApi } from "../../lib/agent-api";
import { jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "./common";
import { runJob } from "./export";
import type { AgentApi } from "../../lib/agent-api";

export function registerGit(registry: ToolRegistry, deps: AgentApi) {
  registry.register(
    defineTool({
      name: "git.get",
      title: "Read Git connection",
      description:
        "Read the destination and repositories available through your current browser installation grant.",
      permission: "git",
      annotations: { readOnlyHint: true, openWorldHint: true },
      input: agentInputs["git.get"],
      handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, "git.get", input)),
    }),
  );
  for (const [name, title, description] of [
    [
      "git.connect",
      "Configure Git sync",
      "Set or replace the destination using an existing GitHub installation. Confirm repository root replacement with the user before setting confirmRoot. Auto-sync pushes named versions.",
    ],
    [
      "git.disconnect",
      "Disconnect Git",
      "Ask the user to confirm removal of the connection before setting confirm to true.",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        permission: "git",
        annotations: { ...writeHints(true), openWorldHint: name === "git.connect" },
        input: agentInputs[name],
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }
  registry.register(
    defineTool({
      name: "git.push",
      title: "Sync project to Git",
      description:
        "Supply the connection from git.get as expected to detect destination changes. Push the configured export with a message or named versionId. Set openPullRequest to propose changes. If pending, repeat with only projectId and jobId.",
      permission: ["git", "export"],
      annotations: { ...writeHints(true), openWorldHint: true },
      input: z
        .strictObject({
          projectId: ProjectIdInput,
          jobId: z.uuid().optional(),
          message: z
            .string()
            .trim()
            .min(1)
            .max(500)
            .refine((value) => !value.includes("\0"))
            .optional(),
          versionId: z.uuid().optional(),
          expected: GitSettings.strict().optional(),
          openPullRequest: z.boolean().optional(),
          confirmRoot: z
            .boolean()
            .optional()
            .describe(
              "Explicitly confirm replacing every file when syncing to the repository root.",
            ),
        })
        .refine(({ jobId, message, versionId, expected, openPullRequest, confirmRoot }) =>
          jobId
            ? !expected &&
              !message &&
              !versionId &&
              openPullRequest === undefined &&
              confirmRoot === undefined
            : !!expected && (!!message || !!versionId),
        ),
      handler: ({ projectId, jobId, openPullRequest, ...input }, ctx) =>
        runJob(deps, ctx, projectId, "git.push", { ...input, pullRequest: openPullRequest }, jobId),
    }),
  );
}
