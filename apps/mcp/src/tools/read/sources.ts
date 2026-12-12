import { componentSourceDoc, pageSourceDoc } from "@virta/schema";
import { docCheckpoints, docs, docUpdates, type Db } from "@virta/schema/db";
import { ValidationError } from "@virta/schema/errors";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { clip, MAX_SOURCE_CHARS } from "./common";

/** Largest stored source document (checkpoint and later updates) a read opens. */
export const MAX_SOURCE_DOC_BYTES = 8 * 1024 * 1024;
import type { AgentSession } from "../../session/agent-session";

/**
 * Sources of a page or component of the session's project, read live through its collab
 * connection. Only a source document of this project is opened: its `docs` row must be of the
 * right kind, owned by the project and a child of its root document.
 */
export async function readSource<F extends string>(
  db: Db,
  session: AgentSession,
  kind: "page" | "component",
  docId: string,
): Promise<{ fields: Record<F, string>; truncated: F[] } | null> {
  const [row] = await db
    .select({ id: docs.id })
    .from(docs)
    .where(
      and(
        eq(docs.id, docId),
        eq(docs.kind, kind),
        eq(docs.ownerId, session.projectId),
        eq(docs.parentDocId, session.rootDocId),
      ),
    );
  if (!row) return null;
  if ((await storedBytes(db, row.id)) > MAX_SOURCE_DOC_BYTES) {
    throw new ValidationError(
      [
        {
          path: [],
          code: "too_large",
          message: `The ${kind} source exceeds ${String(MAX_SOURCE_DOC_BYTES)} bytes and is not read`,
        },
      ],
      "Source too large",
    );
  }
  // Opened for this read only: the session does not keep every source it ever read.
  const raw = await session.read(
    row.id,
    (doc) =>
      (kind === "page" ? pageSourceDoc(doc) : componentSourceDoc(doc)).toJSON() as Record<
        F,
        string
      >,
  );
  return clipSource(raw);
}

/**
 * The stored size of a document: its latest checkpoint and the updates after it. Bounds what a
 * read opens, before the document is synced.
 */
async function storedBytes(db: Db, docId: string): Promise<number> {
  const [latest] = await db
    .select({
      upto: docCheckpoints.uptoUpdateId,
      bytes: sql<number>`octet_length(${docCheckpoints.state})`.mapWith(Number),
    })
    .from(docCheckpoints)
    .where(eq(docCheckpoints.docId, docId))
    .orderBy(desc(docCheckpoints.uptoUpdateId), desc(docCheckpoints.createdAt))
    .limit(1);
  const [updates] = await db
    .select({
      bytes: sql<number>`coalesce(sum(octet_length(${docUpdates.update})), 0)`.mapWith(Number),
    })
    .from(docUpdates)
    .where(and(eq(docUpdates.docId, docId), gt(docUpdates.id, latest?.upto ?? 0n)));
  return (latest?.bytes ?? 0) + (updates?.bytes ?? 0);
}

/** Source fields with the very long ones clipped, and the names of those. */
export function clipSource<F extends string>(
  raw: Record<F, string>,
): { fields: Record<F, string>; truncated: F[] } {
  const fields = {} as Record<F, string>;
  const truncated: F[] = [];
  for (const field of Object.keys(raw) as F[]) {
    const clipped = clip(raw[field], MAX_SOURCE_CHARS);
    fields[field] = clipped.text;
    if (clipped.truncated) truncated.push(field);
  }
  return { fields, truncated };
}
