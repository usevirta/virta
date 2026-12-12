import {
  Anchor,
  BoardTimer,
  CommentBody,
  commentActions,
  workshopVote,
  workshopTimer,
} from "@virta/schema";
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
  registry.register(
    defineTool({
      name: "comment.people",
      title: "List mentionable people",
      description: "List the people you can mention in project comments.",
      permission: "read",
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      input: commentActions["comment.people"].safeExtend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        return jsonResult(
          await post(
            await session(projectId),
            signal,
            "comment.people",
            input,
            z.object({ people: z.array(z.object({ id: z.uuid(), name: z.string() })) }),
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "comment.markRead",
      title: "Mark thread read",
      description: "Mark this thread read for your account.",
      permission: "read",
      annotations: writeHints(false),
      input: commentActions["comment.markRead"].safeExtend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        return jsonResult(
          await post(
            await session(projectId),
            signal,
            "comment.markRead",
            input,
            z.object({ read: z.literal(true) }),
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "comment.reopen",
      title: "Reopen thread",
      description: "Reopen a resolved project thread.",
      permission: "comment",
      annotations: writeHints(false),
      input: commentActions["comment.reopen"].safeExtend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        return jsonResult(
          await post(
            await session(projectId),
            signal,
            "comment.reopen",
            input,
            z.object({ id: z.uuid(), status: z.literal("open") }).passthrough(),
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "comment.update",
      title: "Edit or delete comment",
      description: "Supply a replacement body or delete=true for your own agent comment.",
      permission: "comment",
      annotations: writeHints(true),
      input: commentActions["comment.update"].safeExtend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        return jsonResult(
          await post(
            await session(projectId),
            signal,
            "comment.update",
            input,
            z.union([
              z.object({
                id: z.uuid(),
                body: CommentBody,
                authorId: z.uuid(),
                authorKind: z.literal("agent"),
                editedAt: z.iso.datetime(),
              }),
              z.object({ deleted: z.literal(true) }),
            ]),
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "comment.react",
      title: "Set reaction",
      description: "Add or remove your emoji reaction.",
      permission: "comment",
      annotations: writeHints(false),
      input: commentActions["comment.react"].safeExtend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        return jsonResult(
          await post(
            await session(projectId),
            signal,
            "comment.react",
            input,
            z.object({
              reactions: z.array(
                z.object({ emoji: z.string(), userId: z.uuid(), commentId: z.uuid() }),
              ),
            }),
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "workshop.vote",
      title: "Run board voting",
      description:
        "Start voting with selectedIds and 1–12 votesPerUser (default 5). Selected non-section nodes and stickies under selected parents qualify. Groups are excluded. sectionId adds a section to the selection. If nothing qualifies, use all stickies or, if none, all eligible nodes. Vote with nodeId and delta (default +1). Only your dots are visible until end. All actions require write and project editing access.",
      permission: "write",
      annotations: writeHints(false),
      input: workshopVote.safeExtend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        return jsonResult(
          await post(
            await session(projectId),
            signal,
            "workshop.vote",
            input,
            z.object({
              active: z.boolean(),
              votesPerUser: z.int(),
              total: z.int(),
              totals: z.record(z.string(), z.int()),
            }),
          ),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "workshop.timer",
      title: "Control shared timer",
      description:
        "Start with seconds in whole minutes (60–7200, multiples of 60), start without seconds to resume, pause or stop.",
      permission: "write",
      annotations: writeHints(false),
      input: workshopTimer.safeExtend({ projectId: ProjectIdInput }),
      handler: async ({ projectId, ...input }, { session, signal }) => {
        return jsonResult(
          await post(
            await session(projectId),
            signal,
            "workshop.timer",
            input,
            z.object({ timer: BoardTimer.nullable() }),
          ),
        );
      },
    }),
  );
}
