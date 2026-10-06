import * as Y from "yjs";
import { PageSource } from "../doc/page";
import { TextDocAccessor, transact, type DocOrigin } from "./accessors";

/**
 * A page's sources live in their own collaborative document, a separate
 * Hocuspocus document keyed by its `docs.id` (kind `page`, `parent_doc_id` =
 * the project doc). The collab server opens it writable only for the lock
 * holder. Each field is a top-level Y.Text.
 */
export const PAGE_SOURCE_FIELDS = ["html", "css", "js", "managedCss"] as const;
export type PageSourceField = (typeof PAGE_SOURCE_FIELDS)[number];
export type PageSourceDocAccessor = TextDocAccessor<PageSourceField>;

export function pageSourceDoc(doc: Y.Doc): PageSourceDocAccessor {
  return new TextDocAccessor(doc, PAGE_SOURCE_FIELDS);
}

/** Creates a page source document; missing fields start empty. */
export function createPageSourceDoc(init: Partial<PageSource>, origin: DocOrigin): Y.Doc {
  const doc = new Y.Doc();
  transact(doc, origin, () => {
    for (const field of PAGE_SOURCE_FIELDS) {
      const text = doc.getText(field);
      const content = init[field];
      if (content) text.insert(0, content);
    }
  });
  return doc;
}

/** Validated JSON of a page source document; throws a ZodError on invalid content. */
export function pageSourceToJSON(doc: Y.Doc): PageSource {
  return PageSource.parse(pageSourceDoc(doc).toJSON());
}
