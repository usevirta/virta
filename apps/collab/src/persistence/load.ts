import { getSchemaVersion, migrateDoc } from "@virta/schema";
import * as Y from "yjs";
import type { ActorRef, DocStore, StoredDoc } from "./store";

/**
 * Author of server-originated changes (load-time migrations, service connections, server-side
 * transactions without a user). `actor_kind` has no system value, so these rows are `agent`
 * with a null `actor_id`; a user row always carries its user id.
 */
export const SYSTEM_ACTOR: ActorRef = { actorId: null, actorKind: "agent" };

/** Result of rebuilding a document in memory, before anything is written back. */
export type Hydration = {
  /** The update produced by a load-time migration, or null when none ran. */
  migration: Uint8Array | null;
  /** The schema version to record on the `docs` row, or null when it is already correct. */
  schemaVersion: number | null;
};

/**
 * Applies the checkpoint and the later updates (already in id order) to `doc`, then migrates it.
 * Only project documents carry `meta.schemaVersion` today; page, component and library documents
 * have no migrations yet and are loaded as stored.
 *
 * Migrations run here and only here: server-side, once, on load (M0-08).
 */
export function hydrate(doc: Y.Doc, stored: StoredDoc): Hydration {
  const parts = stored.checkpoint ? [stored.checkpoint, ...stored.updates] : stored.updates;
  if (parts.length > 0) Y.applyUpdate(doc, Y.mergeUpdates(parts), "system");

  if (stored.kind !== "project") return { migration: null, schemaVersion: null };

  const before = getSchemaVersion(doc);
  const stateBefore = Y.encodeStateVector(doc);
  migrateDoc(doc);
  const after = getSchemaVersion(doc);
  return {
    migration: after === before ? null : Y.encodeStateAsUpdate(doc, stateBefore),
    schemaVersion: after === stored.schemaVersion ? null : after,
  };
}

export class DocNotFoundError extends Error {
  constructor(readonly docId: string) {
    super(`Document ${docId} does not exist`);
    this.name = "DocNotFoundError";
  }
}

/**
 * Loads a document from Postgres into `doc` and persists the migration it needed, if any, so a
 * reload starts from the migrated state instead of migrating again. Throws when the document
 * does not exist or was written by a newer schema than this server knows.
 */
export async function loadDocument(store: DocStore, docId: string, doc: Y.Doc): Promise<void> {
  const stored = await store.load(docId);
  if (stored === null) throw new DocNotFoundError(docId);
  const { migration, schemaVersion } = hydrate(doc, stored);
  if (migration !== null || schemaVersion !== null) {
    await store.recordMigration(
      docId,
      migration === null ? null : { update: migration, actor: SYSTEM_ACTOR },
      schemaVersion ?? getSchemaVersion(doc),
    );
  }
}
