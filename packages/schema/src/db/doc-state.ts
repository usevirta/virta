import { and, asc, desc, eq, gt, lte, max, sql } from "drizzle-orm";
import * as Y from "yjs";
import { type Db } from "./client";
import { docCheckpoints, docs, docUpdates } from "./schema";

export type DocKind = (typeof docs.$inferSelect)["kind"];

/** Everything needed to rebuild a document: latest checkpoint plus the updates written after it. */
export type StoredDoc = {
  kind: DocKind;
  schemaVersion: number;
  checkpoint: Uint8Array | null;
  /** Id of the last update the checkpoint covers; 0 when there is no checkpoint. */
  checkpointUptoUpdateId: bigint;
  updates: Uint8Array[];
  /** Id of the last update in `updates`, or the checkpoint's when none follow it. */
  lastUpdateId: bigint;
};

export type LoadDocStateOptions = {
  /** Ignore updates with a larger id, so the result is a stable cut of the history. */
  maxUpdateId?: bigint;
};

/**
 * Reads a document's latest checkpoint and the updates after it, in id order. Null when the
 * `docs` row does not exist. Shared by the collab server (loading) and the worker (compaction).
 */
export async function loadDocState(
  db: Pick<Db, "select">,
  docId: string,
  options: LoadDocStateOptions = {},
): Promise<StoredDoc | null> {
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
  const after = checkpoint?.uptoUpdateId ?? 0n;
  const rows = await db
    .select({ id: docUpdates.id, update: docUpdates.update })
    .from(docUpdates)
    .where(
      and(
        eq(docUpdates.docId, docId),
        gt(docUpdates.id, after),
        options.maxUpdateId === undefined ? undefined : lte(docUpdates.id, options.maxUpdateId),
      ),
    )
    .orderBy(asc(docUpdates.id));

  return {
    kind: doc.kind,
    schemaVersion: doc.schemaVersion,
    checkpoint: checkpoint?.state ?? null,
    checkpointUptoUpdateId: after,
    updates: rows.map((row) => row.update),
    lastUpdateId: rows.at(-1)?.id ?? after,
  };
}

/**
 * Serialize update allocation per document. Compaction uses the highest committed id as its cut,
 * so a later id must never commit ahead of an earlier one from an in-flight copy or collab batch.
 */
export async function lockDocUpdates(tx: Pick<Db, "select">, docId: string): Promise<void> {
  await tx.select({ id: docs.id }).from(docs).where(eq(docs.id, docId)).for("no key update");
}

/** Id of the newest update of a document, or null when it has none. */
export async function latestUpdateId(db: Db, docId: string): Promise<bigint | null> {
  const [row] = await db
    .select({ id: max(docUpdates.id) })
    .from(docUpdates)
    .where(eq(docUpdates.docId, docId));
  return row?.id ?? null;
}

/** Applies the checkpoint, then the later updates (already in id order), to `doc`. */
export function applyStoredDoc(
  doc: Y.Doc,
  stored: Pick<StoredDoc, "checkpoint" | "updates">,
): void {
  const parts = stored.checkpoint ? [stored.checkpoint, ...stored.updates] : stored.updates;
  if (parts.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(parts), "system");
}

/** Largest stored source document (checkpoint and later updates) a read opens. */
export const MAX_SOURCE_DOC_BYTES = 8 * 1024 * 1024;

/**
 * The stored size of a document: its latest checkpoint and the updates after it. Bounds what a
 * read opens, before the document is synced.
 */
export async function storedBytes(db: Pick<Db, "select">, docId: string): Promise<number> {
  const [latest] = await db
    .select({
      upto: docCheckpoints.uptoUpdateId,
      bytes: sql<number>`octet_length(${docCheckpoints.state})`.mapWith(Number),
    })
    .from(docCheckpoints)
    .where(eq(docCheckpoints.docId, docId))
    .orderBy(desc(docCheckpoints.uptoUpdateId), desc(docCheckpoints.createdAt))
    .limit(1);
  const [updates] = await db
    .select({
      bytes: sql<number>`coalesce(sum(octet_length(${docUpdates.update})), 0)`.mapWith(Number),
    })
    .from(docUpdates)
    .where(and(eq(docUpdates.docId, docId), gt(docUpdates.id, latest?.upto ?? 0n)));
  return (latest?.bytes ?? 0) + (updates?.bytes ?? 0);
}
