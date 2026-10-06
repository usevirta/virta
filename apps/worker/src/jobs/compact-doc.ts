import {
  applyStoredDoc,
  docCheckpoints,
  latestUpdateId,
  loadDocState,
  type Db,
  type StoredDoc,
} from "@virta/schema/db";
import * as Y from "yjs";

export type CompactionStore = {
  /** Id of the newest update of the document, or null when it has none. */
  latestUpdateId(docId: string): Promise<bigint | null>;
  /** Latest checkpoint plus the updates after it, up to and including `maxUpdateId`. */
  load(docId: string, maxUpdateId: bigint): Promise<StoredDoc | null>;
  writeCheckpoint(docId: string, uptoUpdateId: bigint, state: Uint8Array): Promise<void>;
};

export type CompactionResult =
  | { status: "compacted"; uptoUpdateId: bigint; updatesFolded: number }
  | { status: "skipped"; reason: "doc-missing" | "no-updates" | "up-to-date" };

export function createCompactionStore(db: Db): CompactionStore {
  return {
    latestUpdateId: (docId) => latestUpdateId(db, docId),
    load: (docId, maxUpdateId) => loadDocState(db, docId, { maxUpdateId }),
    async writeCheckpoint(docId, uptoUpdateId, state) {
      await db.insert(docCheckpoints).values({ docId, uptoUpdateId, state });
    },
  };
}

/**
 * Folds a document's history into a new checkpoint. The cut is the newest update id seen when the
 * job starts, so updates arriving meanwhile are left for the next run. Idempotent: nothing is
 * written when the latest checkpoint already covers that update. Updates are never deleted,
 * versions reference checkpoints and history stays complete.
 */
export async function compactDoc(store: CompactionStore, docId: string): Promise<CompactionResult> {
  const maxUpdateId = await store.latestUpdateId(docId);
  if (maxUpdateId === null) return { status: "skipped", reason: "no-updates" };

  const stored = await store.load(docId, maxUpdateId);
  if (stored === null) return { status: "skipped", reason: "doc-missing" };
  if (stored.updates.length === 0) return { status: "skipped", reason: "up-to-date" };

  const doc = new Y.Doc();
  try {
    applyStoredDoc(doc, stored);
    const state = Y.encodeStateAsUpdate(doc);
    await store.writeCheckpoint(docId, stored.lastUpdateId, state);
  } finally {
    doc.destroy();
  }
  return {
    status: "compacted",
    uptoUpdateId: stored.lastUpdateId,
    updatesFolded: stored.updates.length,
  };
}
