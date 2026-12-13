import { existsSync } from "node:fs";
import { migrateDoc, Node, projectDoc, type Page } from "@virta/schema";
import { applyStoredDoc, createDb, docs, docUpdates, loadDocState } from "@virta/schema/db";
import { and, eq, sql } from "drizzle-orm";
import * as Y from "yjs";

type Origin = NonNullable<Page["origin"]>;
export type ConnectorSummary = {
  id: string;
  dashed: boolean;
  proposalId: string | undefined;
  from: string | undefined;
  to: string | undefined;
};
export type PageSummary = { id: string; name: string; origin: Origin | undefined };

function database() {
  if (!process.env["DATABASE_URL"])
    process.loadEnvFile(existsSync(".env") ? ".env" : ".env.example");
  return createDb(process.env["DATABASE_URL"]!);
}

/**
 * The persisted project document, for assertions the product API does not expose (a page's
 * `origin`). Documents reach the database a moment after the last edit, so poll the caller.
 */
async function withProject<T>(
  projectId: string,
  read: (project: ReturnType<typeof projectDoc>) => T,
): Promise<T | undefined> {
  const db = database();
  try {
    const [root] = await db
      .select({ id: docs.id })
      .from(docs)
      .where(and(eq(docs.ownerId, projectId), eq(docs.kind, "project")));
    if (!root) return undefined;
    const state = await loadDocState(db, root.id);
    if (!state) return undefined;
    const doc = new Y.Doc();
    try {
      applyStoredDoc(doc, state);
      migrateDoc(doc);
      return read(projectDoc(doc));
    } finally {
      doc.destroy();
    }
  } finally {
    await db.$client.end();
  }
}

export async function readPages(projectId: string): Promise<PageSummary[]> {
  return (
    (await withProject(projectId, (project) =>
      project.pages.ids().map((id) => {
        const page = project.pages.get(id);
        return { id, name: page?.name ?? "", origin: page?.origin };
      }),
    )) ?? []
  );
}

/** Every connector on every board: the board tool does not report `dashed` or `proposalId`. */
export async function readConnectors(projectId: string): Promise<ConnectorSummary[]> {
  return (
    (await withProject(projectId, (project) =>
      project.boards.ids().flatMap((boardId) => {
        const nodes = project.boards.at(boardId)?.record("nodes");
        return (nodes?.ids() ?? []).flatMap((id) => {
          const node = Node.safeParse(nodes?.get(id)).data;
          return node?.type === "connector"
            ? [
                {
                  id,
                  dashed: node.dashed === true,
                  proposalId: node.proposalId,
                  from: node.start.nodeId,
                  to: node.end.nodeId,
                },
              ]
            : [];
        });
      }),
    )) ?? []
  );
}

/** How many persisted document updates of a project (root and sources) each kind of actor wrote. */
export async function updateCountsByActor(
  projectId: string,
): Promise<{ user: number; agent: number }> {
  const db = database();
  try {
    const rows = await db
      .select({ kind: docUpdates.actorKind, total: sql<number>`count(*)::int` })
      .from(docUpdates)
      .innerJoin(docs, eq(docs.id, docUpdates.docId))
      .where(eq(docs.ownerId, projectId))
      .groupBy(docUpdates.actorKind);
    const count = (kind: "user" | "agent") => rows.find((row) => row.kind === kind)?.total ?? 0;
    return { user: count("user"), agent: count("agent") };
  } finally {
    await db.$client.end();
  }
}
