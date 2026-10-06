import type { DocKind } from "@virta/schema/db";

/**
 * Page and component sources live in subdocuments (02 §5): separate collab documents keyed by
 * their `docs.id`, with `parent_doc_id` pointing at the project or library document. Clients open
 * them on demand, on the same socket as the root document, and the server treats them like any
 * other document: authorized through the parent chain (auth.ts), loaded from their checkpoint and
 * updates and persisted in batches (persistence). They carry no `schemaVersion`, so loading them
 * never runs the project migrations.
 *
 * Source subdocuments are the documents whose write access follows the object lock (14 · Lock);
 * the connection context records the document kind so enforcement can tell them apart.
 */
export const SOURCE_DOC_KINDS = ["page", "component"] as const satisfies readonly DocKind[];

export type SourceDocKind = (typeof SOURCE_DOC_KINDS)[number];

/** True for documents that hold the source of one page or component. */
export function isSourceDoc(kind: DocKind): kind is SourceDocKind {
  return (SOURCE_DOC_KINDS as readonly DocKind[]).includes(kind);
}
