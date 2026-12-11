import * as Y from "yjs";
import { layoutPageMeta } from "../ydoc/page-meta";

/**
 * Version 6 to 7: page meta is stored per field. The document title becomes its own key and the
 * meta tags a map of tag entries with fractional order keys, so concurrent edits of the title and
 * of different tags no longer overwrite each other (see `ydoc/page-meta`).
 *
 * It runs on the server when the document loads, before any client edits, so every client edits
 * the same tag entries. Tags keep their legacy ids and the legacy `meta` value stays: running it
 * again changes nothing, and a peer still on version 6 may write the old value later, see
 * `followLegacyPageMeta`.
 */
export function migrateToV7(doc: Y.Doc): void {
  for (const page of doc.getMap("pages").values()) {
    if (page instanceof Y.Map) layoutPageMeta(page);
  }
}

export { followLegacyPageMeta } from "../ydoc/page-meta";
