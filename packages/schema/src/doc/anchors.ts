import { z } from "zod";
import { BoardId, NodeId, Vid } from "./ids";

const unit = z.number().min(0).max(1);

export const Anchor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("board"), boardId: BoardId, x: z.number(), y: z.number() }),
  z.object({ kind: z.literal("node"), boardId: BoardId, nodeId: NodeId, rx: unit, ry: unit }),
  z.object({
    kind: z.literal("element"),
    boardId: BoardId,
    frameId: NodeId,
    vid: Vid,
    rx: unit,
    ry: unit,
    fallback: z.object({ x: z.number(), y: z.number() }),
  }),
  z.object({
    kind: z.literal("area"),
    boardId: BoardId,
    frameId: NodeId.optional(),
    rect: z.object({
      x: z.number(),
      y: z.number(),
      w: z.number().nonnegative(),
      h: z.number().nonnegative(),
    }),
  }),
]);
export type Anchor = z.infer<typeof Anchor>;
