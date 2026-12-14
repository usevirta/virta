import * as Y from "yjs";
import { migrateToV1 } from "./v1";
import { migrateToV11 } from "./v11";
import { migrateToV12 } from "./v12";
import { migrateToV13 } from "./v13";
import { migrateToV16 } from "./v16";
import { migrateToV2 } from "./v2";
import { migrateToV3 } from "./v3";
import { migrateToV4 } from "./v4";
import { migrateToV5 } from "./v5";
import { migrateToV6 } from "./v6";
import { migrateToV7 } from "./v7";

/** Moves a document from schema version N to N + 1; the runner records the new version. */
export type Migration = (doc: Y.Doc) => void;

/** Ordered migrations: index 0 moves version 0 to 1, index 1 moves 1 to 2, and so on. */
export const MIGRATIONS: readonly Migration[] = [
  migrateToV1,
  migrateToV2,
  migrateToV3,
  migrateToV4,
  migrateToV5,
  migrateToV6,
  migrateToV7,
  // Version 8 adds optional overlay properties. Existing flows use center and outside dismissal.
  () => undefined,
  // Version 9 adds the project font list.
  (doc) => {
    const library = doc.getMap("library");
    if (!library.has("fonts")) library.set("fonts", new Y.Map());
  },
  // Version 10 admits copiedPrefix on a component. Existing masters inherit their library prefix.
  () => undefined,
  migrateToV11,
  migrateToV12,
  migrateToV13,
  // Version 14 allows a default font family. Existing projects keep their inherited fonts.
  () => undefined,
  // Version 15 adds an optional proposal id to connectors. Existing connectors remain ordinary.
  () => undefined,
  migrateToV16,
  // Version 17 adds optional allowFrames on pages. Existing pages keep nested frames blocked.
  () => undefined,
];

/** Schema version of a freshly created or fully migrated document (02 §4). */
export const CURRENT_SCHEMA_VERSION = MIGRATIONS.length;
