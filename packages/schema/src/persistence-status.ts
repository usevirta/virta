import { z } from "zod";

/**
 * Stateless collab message telling one document connection whether its edits are durable (02 §3).
 * The server sends it when the connection opens, whenever it changes, and after each write to
 * Postgres:
 *
 * - `saved`: every update this connection got applied (and, right after it opens, every update of
 *   the document) is stored in Postgres; false from the first unsaved update on.
 * - `accepting`: the server applies this document's updates. False while its write buffer is
 *   full (database outage): updates are refused ("not applied") and the client keeps them, then
 *   sends them again once `accepting` is true.
 */
export const CollabPersistenceMessage = z.object({
  type: z.literal("persistence"),
  saved: z.boolean(),
  accepting: z.boolean(),
});
export type CollabPersistenceMessage = z.infer<typeof CollabPersistenceMessage>;
