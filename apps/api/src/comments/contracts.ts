import { Anchor, BoardId, CommentBody, NodeId, PageId } from "@virta/schema";
import { z } from "zod";
export const ThreadInput = z.strictObject({ anchor: Anchor, body: CommentBody });
export type ThreadInput = z.infer<typeof ThreadInput>;
export const CommentInput = z.strictObject({ body: CommentBody });
export const Status = z.strictObject({ status: z.enum(["open", "resolved"]) });
const flag = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();
export const Filters = z.strictObject({
  boardId: BoardId.optional(),
  frameId: NodeId.optional(),
  pageId: PageId.optional(),
  status: Status.shape.status.optional(),
  mine: flag,
  mentions: flag,
  unread: flag,
});
export type Filters = z.infer<typeof Filters>;
export const Route = z.object({ projectId: z.uuid() });
export const ThreadRoute = Route.extend({ threadId: z.uuid() });
export const CommentRoute = ThreadRoute.extend({ commentId: z.uuid() });
export type ThreadRoute = z.infer<typeof ThreadRoute>;
export type CommentRoute = z.infer<typeof CommentRoute>;
export const ReactionRoute = CommentRoute.extend({ emoji: z.emoji().min(1).max(32) });
