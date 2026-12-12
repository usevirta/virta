import { componentSourceDoc, pageSourceDoc, createPageSourceDoc } from "@virta/schema";
import { docs, storedBytes, MAX_SOURCE_DOC_BYTES, type Db } from "@virta/schema/db";
import { ValidationError } from "@virta/schema/errors";
import { and, eq } from "drizzle-orm";
import { encodeStateAsUpdate } from "yjs";
import { versionHash } from "../../lib/page-write";
import { clip, MAX_SOURCE_CHARS } from "./common";

export { MAX_SOURCE_DOC_BYTES } from "@virta/schema/db";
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
): Promise<{ fields: Record<F, string>; truncated: F[]; baseHash?: string } | null> {
  if (!(await ownsSource(db, session, kind, docId))) return null;
  await assertSourceSize(db, kind, docId);
  return session.read(docId, (doc) => {
    if (kind === "page") {
      const source = pageSourceDoc(doc).toJSON();
      return { ...clipSource(source as Record<F, string>), baseHash: versionHash(source) };
    }
    return clipSource(componentSourceDoc(doc).toJSON() as Record<F, string>);
  });
}

/** Copy live fields without the response clipping applied by readSource. */
export async function copyPageSource(db: Db, session: AgentSession, docId: string) {
  if (!(await ownsSource(db, session, "page", docId))) return null;
  await assertSourceSize(db, "page", docId);
  return session.read(docId, (doc) => {
    const fields = pageSourceDoc(doc).toJSON();
    const state = encodeStateAsUpdate(createPageSourceDoc(fields, "agent"));
    // Buffered edits can put the live copy over the limit before storedBytes sees them.
    checkSourceBytes("page", state.byteLength);
    return { fields, state };
  });
}

export async function ownsSource(
  db: Db,
  session: AgentSession,
  kind: "page" | "component",
  docId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: docs.id })
    .from(docs)
    .where(
      and(
        eq(docs.id, docId),
        eq(docs.kind, kind),
        eq(docs.ownerId, session.libraryId ?? session.projectId),
        eq(docs.parentDocId, session.rootDocId),
      ),
    );
  return row !== undefined;
}

export async function assertSourceSize(
  db: Db,
  kind: "page" | "component",
  docId: string,
): Promise<void> {
  checkSourceBytes(kind, await storedBytes(db, docId));
}

function checkSourceBytes(kind: "page" | "component", bytes: number) {
  if (bytes > MAX_SOURCE_DOC_BYTES) {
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
