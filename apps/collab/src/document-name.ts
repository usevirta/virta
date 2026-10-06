import { z } from "zod";

const PREFIX = "doc:";

/** Canonical (lowercase) UUID, so one `docs` row can never be opened under two names. */
const DocId = z.uuid().regex(/^[0-9a-f-]+$/);

/** The Hocuspocus document name for a `docs` row: `doc:<docs.id>`. */
export function documentName(docId: string): string {
  return `${PREFIX}${DocId.parse(docId)}`;
}

/** Returns the `docs.id` encoded in a document name, or null when the name is not canonical. */
export function parseDocumentName(name: string): string | null {
  if (!name.startsWith(PREFIX)) return null;
  const id = DocId.safeParse(name.slice(PREFIX.length));
  return id.success ? id.data : null;
}
