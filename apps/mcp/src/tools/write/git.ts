import { z } from "zod";
import { ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "./common";
import { runJob } from "./export";
import type { AgentApi } from "../../lib/agent-api";

export function registerGit(registry: ToolRegistry, deps: AgentApi) {
  registry.register(
    defineTool({
      name: "git.push",
      title: "Sync project to Git",
      description:
        "Push the configured export with a message or named versionId. Set openPullRequest to propose changes. If pending, repeat with only projectId and jobId.",
      permission: "git",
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
          openPullRequest: z.boolean().optional(),
          confirmRoot: z
            .boolean()
            .optional()
            .describe(
              "Explicitly confirm replacing every file when syncing to the repository root.",
            ),
        })
        .refine(({ jobId, message, versionId, openPullRequest, confirmRoot }) =>
          jobId
            ? !message && !versionId && openPullRequest === undefined && confirmRoot === undefined
            : !!message || !!versionId,
        ),
      handler: ({ projectId, jobId, openPullRequest, ...input }, ctx) =>
        runJob(deps, ctx, projectId, "git.push", { ...input, pullRequest: openPullRequest }, jobId),
    }),
  );
}
