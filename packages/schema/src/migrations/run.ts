import { transact } from "../ydoc/accessors";
import { CURRENT_SCHEMA_VERSION, MIGRATIONS } from "./registry";
import type * as Y from "yjs";

/** Thrown when a document was written by a newer schema than this build knows. */
export class UnsupportedSchemaVersionError extends Error {
  constructor(
    readonly documentVersion: number,
    readonly currentVersion: number,
  ) {
    super(
      `Document schema version ${documentVersion} is newer than the supported version ${currentVersion}`,
    );
    this.name = "UnsupportedSchemaVersionError";
  }
}

/** Schema version stored in `meta.schemaVersion`; 0 when missing (empty or pre-versioned document). */
export function getSchemaVersion(doc: Y.Doc): number {
  const stored: unknown = doc.getMap("meta").get("schemaVersion");
  return typeof stored === "number" && Number.isInteger(stored) && stored > 0 ? stored : 0;
}

/** False when the document is newer than `CURRENT_SCHEMA_VERSION`; callers should ask for a reload. */
export function canOpen(doc: Y.Doc): boolean {
  return getSchemaVersion(doc) <= CURRENT_SCHEMA_VERSION;
}

/**
 * Applies the pending migrations in one transaction with origin `migration`.
 * A no-op on an up-to-date document; throws `UnsupportedSchemaVersionError` on a newer one.
 *
 * `meta.schemaVersion` lives in a document editors can write, so the server keeps the authority:
 * `recordedVersion` is the version the server recorded for the document (`docs.schema_version`,
 * written atomically with every load-time migration). A document claiming a version newer than
 * this build while the record does not was not migrated by a newer server: its claim is replaced
 * by the recorded version and the migrations run from there (they are idempotent). A record newer
 * than this build means a newer server migrated the document: it is refused whatever the document
 * claims, before anything is changed.
 */
export function migrateDoc(doc: Y.Doc, recordedVersion?: number): void {
  if (recordedVersion !== undefined && recordedVersion > CURRENT_SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(recordedVersion, CURRENT_SCHEMA_VERSION);
  }
  const claimed = getSchemaVersion(doc);
  const from =
    recordedVersion !== undefined &&
    claimed > CURRENT_SCHEMA_VERSION &&
    recordedVersion <= CURRENT_SCHEMA_VERSION
      ? recordedVersion
      : claimed;
  if (from > CURRENT_SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(from, CURRENT_SCHEMA_VERSION);
  }
  if (from === CURRENT_SCHEMA_VERSION && claimed === from) return;
  transact(doc, "migration", () => {
    if (claimed !== from) doc.getMap("meta").set("schemaVersion", from);
    for (let version = from + 1; version <= CURRENT_SCHEMA_VERSION; version++) {
      const migrate = MIGRATIONS[version - 1];
      if (!migrate) throw new Error(`Missing migration to schema version ${version}`);
      migrate(doc);
      doc.getMap("meta").set("schemaVersion", version);
    }
  });
}
