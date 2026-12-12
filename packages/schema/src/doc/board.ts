import { z } from "zod";
import { Flow } from "./flow";
import { BoardId, FlowId, NodeId, StartId, UserId } from "./ids";
import { Node } from "./nodes";

export const StartingPoint = z.object({
  id: StartId,
  name: z.string(),
  frameId: NodeId,
  description: z.string().optional(),
  /** Fractional position in the board's list; entries without one sort first, then by id. */
  order: z.number().optional(),
});
export type StartingPoint = z.infer<typeof StartingPoint>;

export const VOTING_LIMIT = { min: 1, max: 12, default: 5 } as const;

export const BoardVoting = z.object({
  active: z.boolean(),
  votesPerUser: z.number().int().nonnegative(),
  votes: z.record(NodeId, z.record(UserId, z.number().int().nonnegative())),
});
export type BoardVoting = z.infer<typeof BoardVoting>;

export const BoardTimer = z.object({
  durationMs: z.number().nonnegative(),
  endsAt: z.iso.datetime().nullable(),
  startedBy: UserId,
});
export type BoardTimer = z.infer<typeof BoardTimer>;

export const Board = z.object({
  id: BoardId,
  name: z.string(),
  order: z.number(),
  /** Stacking order lives on the nodes (`Node.z`); see `readZOrder`. */
  nodes: z.record(NodeId, Node),
  flows: z.record(FlowId, Flow),
  startingPoints: z.record(StartId, StartingPoint),
  voting: BoardVoting.optional(),
  timer: BoardTimer.optional(),
});
export type Board = z.infer<typeof Board>;
