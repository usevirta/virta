import { z } from "zod";
import { Action } from "./actions";
import { PageId, SnapshotId } from "./ids";

export const Snapshot = z.object({
  id: SnapshotId,
  pageId: PageId,
  name: z.string(),
  actions: z.array(Action),
  initialUrlHash: z.string().optional(),
  repair: z
    .array(z.object({ actionIndex: z.number().int().nonnegative(), proposedVid: z.string() }))
    .optional(),
});
export type Snapshot = z.infer<typeof Snapshot>;
