import {
  followLegacyComponentItems,
  followLegacyNodeText,
  followLegacyPageMeta,
  followLegacyZOrder,
  getSchemaVersion,
  migrateDoc,
  UnsupportedSchemaVersionError,
} from "@virta/schema";
import { applyStoredDoc } from "@virta/schema/db";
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
 * Migrations run here and only here: server-side, once, on load (M0-08). The recorded
 * `docs.schema_version` bounds the version the document may claim (see `migrateDoc`).
 */
export function hydrate(doc: Y.Doc, stored: StoredDoc): Hydration {
  applyStoredDoc(doc, stored);

  if (stored.kind !== "project") return { migration: null, schemaVersion: null };

  const before = getSchemaVersion(doc);
  const stateBefore = Y.encodeStateVector(doc);
  migrateDoc(doc, stored.schemaVersion);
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
 *
 * A project document then follows the layer order writes of version 3 peers (an old tab, or edits
 * queued offline): the schema version guard does not refuse them, so their late moves are carried
 * over to the version 4 keys (`followLegacyZOrder`), and the plain node texts they write become
 * shared texts like the version 5 migration makes them (`followLegacyNodeText`). Component props,
 * slots and variant axes they write as lists are keyed like version 6 does
 * (`followLegacyComponentItems`), and the page meta they write as one value is applied to the
 * version 7 keys (`followLegacyPageMeta`).
 */
export async function loadDocument(store: DocStore, docId: string, doc: Y.Doc): Promise<void> {
  const stored = await store.load(docId);
  if (stored === null) throw new DocNotFoundError(docId);
  const { migration, schemaVersion } = hydrate(doc, stored);
  if (stored.kind === "project") {
    followLegacyZOrder(doc);
    followLegacyNodeText(doc);
    followLegacyComponentItems(doc);
    followLegacyPageMeta(doc);
  }
  if (migration !== null || schemaVersion !== null) {
    await store.recordMigration(
      docId,
      migration === null ? null : { update: migration, actor: SYSTEM_ACTOR },
      schemaVersion ?? getSchemaVersion(doc),
    );
  }
}

/** Reason codes sent to the client when a document cannot be loaded (the web app matches them). */
export type LoadFailureReason = "schema_unsupported" | "load_failed";

/**
 * A load failure with a stable `reason`: Hocuspocus forwards it to the provider in the
 * permission-denied message, so the client can tell a too-new document from a server fault.
 */
export class DocumentLoadError extends Error {
  constructor(
    readonly reason: LoadFailureReason,
    options: { cause: unknown },
  ) {
    super(`Document could not be loaded: ${reason}`, options);
    this.name = "DocumentLoadError";
  }
}

/** Maps any load failure to the error the connection is refused with. */
export function toLoadError(error: unknown): DocumentLoadError {
  return new DocumentLoadError(
    error instanceof UnsupportedSchemaVersionError ? "schema_unsupported" : "load_failed",
    { cause: error },
  );
}
