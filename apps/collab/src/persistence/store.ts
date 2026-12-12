import {
  docs,
  docUpdates,
  loadDocState,
  type Db,
  type DocKind,
  type StoredDoc as FullStoredDoc,
} from "@virta/schema/db";
import { eq } from "drizzle-orm";

/** Author of a persisted update, as stored in `doc_updates.actor_id` / `actor_kind`. */
export type ActorRef = {
  actorId: string | null;
  actorKind: (typeof docUpdates.$inferInsert)["actorKind"];
};

/** One Yjs update waiting to be persisted, with the actor that produced it. */
export type PendingUpdate = { update: Uint8Array; actor: ActorRef };

export type { DocKind };

/** The part of a stored document needed to rebuild it. */
export type StoredDoc = Pick<FullStoredDoc, "kind" | "schemaVersion" | "checkpoint" | "updates">;

export type DocStore = {
  /** Null when the `docs` row does not exist. */
  load(docId: string): Promise<StoredDoc | null>;
  /** Appends updates in order with one multi-row INSERT (one batch). */
  append(docId: string, updates: readonly PendingUpdate[]): Promise<void>;
  /** Persists a load-time migration and the new `docs.schema_version` atomically. */
  recordMigration(
    docId: string,
    migration: PendingUpdate | null,
    schemaVersion: number,
  ): Promise<void>;
};

export function createDocStore(db: Db): DocStore {
  return {
    load: (docId) => loadDocState(db, docId),

    async append(docId, updates) {
      if (updates.length === 0) return;
      // Allocate update ids only after the previous writer commits. A checkpoint cut by
      // bigserial id must never skip a slower batch on a different collab instance.
      await db.transaction(async (tx) => {
        await tx.select({ id: docs.id }).from(docs).where(eq(docs.id, docId)).for("no key update");
        await tx
          .insert(docUpdates)
          .values(updates.map(({ update, actor }) => ({ docId, update, ...actor })));
      });
    },

    async recordMigration(docId, migration, schemaVersion) {
      await db.transaction(async (tx) => {
        await tx.select({ id: docs.id }).from(docs).where(eq(docs.id, docId)).for("no key update");
        if (migration) {
          await tx
            .insert(docUpdates)
            .values({ docId, update: migration.update, ...migration.actor });
        }
        await tx.update(docs).set({ schemaVersion }).where(eq(docs.id, docId));
      });
    },
  };
}
