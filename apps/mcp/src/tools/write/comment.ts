import { Anchor, CommentBody } from "@virta/schema";
import { z } from "zod";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { writeHints } from "./common";

const posted = z.object({
  id: z.uuid(),
  comment: z.object({ id: z.uuid(), authorId: z.uuid(), authorKind: z.literal("agent") }),
});
export function registerCommentWrites(registry: ToolRegistry, deps: AgentApi) {
  const { post } = agentApi(deps, "agent-actions");
  for (const operation of ["create", "reply"] as const) {
    const create = operation === "create";
    const name = "comment." + operation;
    registry.register(
      defineTool({
        name,
        title: create ? "Create comment thread" : "Reply to thread",
        description: create
          ? "Start an anchored thread as an agent."
          : "Post an agent reply in a project thread.",
        permission: "comment",
        annotations: writeHints(false),
        input: create
          ? z.strictObject({ projectId: ProjectIdInput, anchor: Anchor, body: CommentBody })
          : z.strictObject({ projectId: ProjectIdInput, threadId: z.uuid(), body: CommentBody }),
        handler: async ({ projectId, ...input }, { session, signal }) => {
          const result = await post(await session(projectId), signal, name, input, posted);
          return jsonResult({
            threadId: result.id,
            commentId: result.comment.id,
            authorKind: result.comment.authorKind,
            authorId: result.comment.authorId,
          });
        },
      }),
    );
  }
  registry.register(
    defineTool({
      name: "comment.resolve",
      title: "Resolve thread",
      description: "Resolve a thread with the token owner's comment permission.",
      permission: "comment",
      annotations: { ...writeHints(false), idempotentHint: true },
      input: z.strictObject({ projectId: ProjectIdInput, threadId: z.uuid() }),
      handler: async ({ projectId, threadId }, { session, signal }) => {
        const result = await post(
          await session(projectId),
          signal,
          "comment.resolve",
          { threadId },
          z.object({ id: z.uuid(), status: z.literal("resolved") }),
        );
        return jsonResult({ threadId: result.id, status: result.status });
      },
    }),
  );
}
