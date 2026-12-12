import { setTimeout as delay } from "node:timers/promises";
import { ConflictError, DomainError } from "@virta/schema/errors";
import { exportOptions, exportRequest } from "@virta/schema/queues";
import { z } from "zod";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolContext, type ToolRegistry } from "../registry";
import { writeHints } from "./common";

const result = z.object({
  status: z.enum(["queued", "running", "failed", "succeeded"]),
  url: z.url({ protocol: /^https?$/ }).nullish(),
  versionId: z.uuid().nullish(),
  sha: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  number: z.number().int().positive().optional(),
});

export async function runJob(
  deps: AgentApi,
  { session, signal }: ToolContext,
  projectId: string,
  operation: "export.run" | "git.push",
  input: Record<string, unknown>,
  resume?: string,
) {
  const agent = await session(projectId);
  const { post } = agentApi(deps, "agent-actions");
  const jobId =
    resume ?? (await post(agent, signal, operation, input, z.object({ id: z.uuid() }))).id;
  const statusPath = operation === "export.run" ? "export.status" : "git.status";
  // Bound each call so large exports can be resumed without another enqueue.
  for (let attempt = 0; ; attempt++) {
    let job: z.infer<typeof result>;
    try {
      if (attempt) await delay(1500, undefined, { signal });
      job = await post(agent, signal, statusPath, { jobId }, result);
    } catch (error) {
      if (!(error instanceof DomainError))
        throw new ConflictError("Job polling interrupted", { jobId });
      const details = z.record(z.string(), z.unknown()).safeParse(error.details);
      throw new DomainError(error.code, error.message, { ...details.data, jobId });
    }
    if (job.status === "failed") throw new ConflictError(operation + " failed", { jobId });
    if (job.status === "succeeded") {
      if (!job.url) throw new ConflictError("Job result unavailable", { jobId });
      const { url, ...details } = job;
      if (operation === "export.run") return jsonResult({ jobId, ...details, downloadUrl: url });
      return jsonResult({
        jobId,
        ...details,
        ...(job.number ? { prUrl: url } : { commitUrl: url }),
      });
    }
    if (attempt >= 5) return jsonResult({ jobId, status: job.status, retryAfterSeconds: 2 });
  }
}
export function registerExport(registry: ToolRegistry, deps: AgentApi) {
  registry.register(
    defineTool({
      name: "export.run",
      title: "Export project",
      description:
        "Export a version or the current draft. Returns a five-minute download URL. If pending, repeat with only projectId and jobId.",
      permission: "export",
      annotations: writeHints(false),
      input: z
        .strictObject({
          projectId: ProjectIdInput,
          jobId: z.uuid().optional(),
          profile: exportRequest.shape.profile.optional(),
          versionId: z.uuid().optional(),
          options: exportOptions.optional(),
        })
        .refine(({ jobId, profile, versionId, options }) =>
          jobId ? !profile && !versionId && !options : !!profile,
        ),
      handler: ({ projectId, jobId, ...input }, ctx) =>
        runJob(deps, ctx, projectId, "export.run", { ...input, target: "download" }, jobId),
    }),
  );
}
