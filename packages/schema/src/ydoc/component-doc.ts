import * as Y from "yjs";
import { ComponentSource } from "../doc/library";
import { TextDocAccessor, transact, type DocOrigin } from "./accessors";

/**
 * A component master's sources live in their own collaborative document, a
 * separate Hocuspocus document keyed by its `docs.id` (kind `component`,
 * `parent_doc_id` = the project or library doc). The collab server opens it
 * writable only for the lock holder. Each field is a top-level Y.Text.
 */
export const COMPONENT_SOURCE_FIELDS = ["template", "css", "js"] as const;
export type ComponentSourceField = (typeof COMPONENT_SOURCE_FIELDS)[number];
export type ComponentSourceDocAccessor = TextDocAccessor<ComponentSourceField>;

export function componentSourceDoc(doc: Y.Doc): ComponentSourceDocAccessor {
  return new TextDocAccessor(doc, COMPONENT_SOURCE_FIELDS);
}

/** Creates a component source document; missing fields start empty. */
export function createComponentSourceDoc(init: Partial<ComponentSource>, origin: DocOrigin): Y.Doc {
  const doc = new Y.Doc();
  transact(doc, origin, () => {
    for (const field of COMPONENT_SOURCE_FIELDS) {
      const text = doc.getText(field);
      const content = init[field];
      if (content) text.insert(0, content);
    }
  });
  return doc;
}

/** Validated JSON of a component source document; throws a ZodError on invalid content. */
export function componentSourceToJSON(doc: Y.Doc): ComponentSource {
  return ComponentSource.parse(componentSourceDoc(doc).toJSON());
}
