import { docCheckpoints, docs, docUpdates, type Db } from "@virta/schema/db";
import { and, asc, desc, eq, gt } from "drizzle-orm";

/** Author of a persisted update, as stored in `doc_updates.actor_id` / `actor_kind`. */
export type ActorRef = {
  actorId: string | null;
  actorKind: (typeof docUpdates.$inferInsert)["actorKind"];
};

/** One Yjs update waiting to be persisted, with the actor that produced it. */
export type PendingUpdate = { update: Uint8Array; actor: ActorRef };

export type DocKind = (typeof docs.$inferSelect)["kind"];

/** Everything needed to rebuild a document: latest checkpoint plus the updates written after it. */
export type StoredDoc = {
  kind: DocKind;
  schemaVersion: number;
  checkpoint: Uint8Array | null;
  updates: Uint8Array[];
};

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
    async load(docId) {
      const [doc] = await db
        .select({ kind: docs.kind, schemaVersion: docs.schemaVersion })
        .from(docs)
        .where(eq(docs.id, docId));
      if (!doc) return null;

      // The checkpoint covering the most updates is the latest; checkpoints are never rewritten.
      const [checkpoint] = await db
        .select({ state: docCheckpoints.state, uptoUpdateId: docCheckpoints.uptoUpdateId })
        .from(docCheckpoints)
        .where(eq(docCheckpoints.docId, docId))
        .orderBy(desc(docCheckpoints.uptoUpdateId), desc(docCheckpoints.createdAt))
        .limit(1);
      const rows = await db
        .select({ update: docUpdates.update })
        .from(docUpdates)
        .where(and(eq(docUpdates.docId, docId), gt(docUpdates.id, checkpoint?.uptoUpdateId ?? 0n)))
        .orderBy(asc(docUpdates.id));

      return {
        kind: doc.kind,
        schemaVersion: doc.schemaVersion,
        checkpoint: checkpoint?.state ?? null,
        updates: rows.map((row) => row.update),
      };
    },

    async append(docId, updates) {
      if (updates.length === 0) return;
      // Rows of one multi-row INSERT take their bigserial ids in VALUES order.
      await db
        .insert(docUpdates)
        .values(updates.map(({ update, actor }) => ({ docId, update, ...actor })));
    },

    async recordMigration(docId, migration, schemaVersion) {
      await db.transaction(async (tx) => {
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
