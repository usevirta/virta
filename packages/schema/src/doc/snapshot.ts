import { z } from "zod";
import { Action } from "./actions";
import { PageId, SnapshotId, Vid } from "./ids";
import { ZKey } from "./nodes";

export const Snapshot = z.object({
  id: SnapshotId,
  pageId: PageId,
  name: z.string(),
  actions: z.array(Action),
  initialUrlHash: z.string().optional(),
  /**
   * Fractional key placing the snapshot among those of its page (sorted by `(order, id)`, same
   * key format as `Node.z`). Written by the snapshot operations; a missing or badly written key
   * reads as the lowest one instead of making the snapshot invalid.
   */
  order: ZKey.optional().catch(undefined),
  repair: z
    .array(z.object({ actionIndex: z.number().int().nonnegative(), proposedVid: Vid }))
    .optional(),
});
export type Snapshot = z.infer<typeof Snapshot>;
