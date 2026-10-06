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
 */
export function migrateDoc(doc: Y.Doc): void {
  const from = getSchemaVersion(doc);
  if (from > CURRENT_SCHEMA_VERSION) {
    throw new UnsupportedSchemaVersionError(from, CURRENT_SCHEMA_VERSION);
  }
  if (from === CURRENT_SCHEMA_VERSION) return;
  transact(doc, "migration", () => {
    for (let version = from + 1; version <= CURRENT_SCHEMA_VERSION; version++) {
      const migrate = MIGRATIONS[version - 1];
      if (!migrate) throw new Error(`Missing migration to schema version ${version}`);
      migrate(doc);
      doc.getMap("meta").set("schemaVersion", version);
    }
  });
}
