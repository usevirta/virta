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
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 10_000);
  const poll = AbortSignal.any([signal, deadline.signal]);
  // Bound even a transport that ignores cancellation.
  const interrupted = new Promise<never>((_, reject) => {
    poll.addEventListener(
      "abort",
      () => reject(new ConflictError("Job polling interrupted", { jobId })),
      { once: true },
    );
  });
  try {
    for (let attempt = 0; ; attempt++) {
      let job: z.infer<typeof result>;
      try {
        poll.throwIfAborted();
        if (attempt) await delay(1500, undefined, { signal: poll });
        job = await Promise.race([post(agent, poll, statusPath, { jobId }, result), interrupted]);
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
  } finally {
    clearTimeout(timer);
  }
}
export function registerExport(registry: ToolRegistry, deps: AgentApi) {
  registry.register(
    defineTool({
      name: "export.get",
      title: "Read export progress",
      description:
        "Read job steps and refresh the five-minute signed download URL without enqueueing another export.",
      permission: "export",
      annotations: { readOnlyHint: true },
      input: z.strictObject({ projectId: ProjectIdInput, jobId: z.uuid() }),
      handler: async ({ projectId, jobId }, { session, signal }) => {
        const agent = await session(projectId);
        const { status, log, url, versionId } = await agentApi(deps, "agent-actions").post(
          agent,
          signal,
          "export.status",
          { jobId },
          result.extend({ log: z.string() }),
        );
        const progress = log.split("\n");
        return jsonResult({
          jobId,
          status,
          versionId,
          progress,
          ...(status === "succeeded" && url && { downloadUrl: url }),
          ...(status === "failed" && { error: progress.at(-1) }),
        });
      },
    }),
  );
  registry.register(
    defineTool({
      name: "export.run",
      title: "Export project",
      description:
        "Export a version or the current draft. Returns a five-minute download URL. Poll with export.get. The first dataset per page is used by default. Pass an empty datasets object to keep placeholders.",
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
