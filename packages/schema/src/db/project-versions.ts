import { and, desc, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { ConflictError, NotFoundError } from "../errors";
import {
  applyStoredDoc,
  docCheckpoints,
  docs,
  projects,
  projectVersions,
  projectVersionSources,
  type Db,
} from "./index";

type Kind = (typeof projectVersions.$inferInsert)["kind"];
type Cut = {
  id: string;
  kind: string;
  checkpoint: string | null;
  base: Buffer | null;
  updates: Buffer[] | null;
  watermark: string;
};

export class ProjectVersions {
  constructor(
    private readonly db: Db,
    private readonly flush: (docId: string) => Promise<void>,
  ) {}

  async captureProjectVersion(
    projectId: string,
    kind: Kind,
    name?: string,
    description?: string,
    actor?: string,
    onCaptured?: (id: string, tx: Pick<Db, "insert" | "select" | "update">) => Promise<void>,
    lockDocuments = false,
    onUnchanged?: (id: string, tx: Pick<Db, "insert" | "select">) => Promise<void>,
  ) {
    // A subdocument may be created while the holders flush. Retry if the cut includes a
    // document we have not flushed yet. Never hold a pool connection while awaiting holders.
    for (let attempt = 0; attempt < 5; attempt++) {
      const owned = await this.db
        .select({ id: docs.id })
        .from(docs)
        .where(eq(docs.ownerId, projectId));
      const flushed = new Set(owned.map((d) => d.id));
      for (let offset = 0; offset < owned.length; offset += 16) {
        await Promise.all(owned.slice(offset, offset + 16).map(({ id }) => this.flush(id)));
      }
      const result = await this.db.transaction(async (tx) => {
        // Serialize captures before taking the statement snapshot, including the comparison
        // against the previous version. Concurrent close and interval triggers share this guard.
        const [project] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.id, projectId))
          .for("no key update");
        if (!project) throw new NotFoundError("Project not found");
        // A restore appends against this exact cut. Serialize with persistence writers.
        if (lockDocuments)
          await tx
            .select({ id: docs.id })
            .from(docs)
            .where(eq(docs.ownerId, projectId))
            .orderBy(docs.id)
            .for("no key update");
        const { rows } = await tx.execute<Cut>(sql`
          select d.id, d.kind, cp.id as checkpoint,
                 case when changes.updates is not null then cp.state end as base,
                 changes.updates, coalesce(changes.last_id, cp.upto_update_id, 0)::text as watermark
          from docs root join docs d on d.id = root.id or
            (d.parent_doc_id = root.id and d.owner_id = root.owner_id and d.kind in ('page','component'))
          left join lateral (select id, state, upto_update_id from doc_checkpoints where doc_id = d.id
            order by upto_update_id desc, created_at desc, id desc limit 1) cp on true
          left join lateral (select array_agg(u.update order by u.id) as updates, max(u.id) as last_id
            from doc_updates u where u.doc_id = d.id and u.id > coalesce(cp.upto_update_id, 0)) changes on true
          where root.kind = 'project' and root.owner_id = ${projectId}`);
        const root = rows.find((row) => row.kind === "project");
        if (!root) throw new NotFoundError("Project document not found");
        if (rows.some((row) => !flushed.has(row.id))) return undefined;

        if (kind === "auto") {
          const [previous] = await tx
            .select({ id: projectVersions.id, checkpoint: projectVersions.checkpointId })
            .from(projectVersions)
            .where(eq(projectVersions.projectId, projectId))
            .orderBy(desc(projectVersions.createdAt), desc(projectVersions.id))
            .limit(1);
          if (previous) {
            const { rows: refs } = await tx.execute<{ id: string; watermark: string }>(sql`
              select doc_id as id, upto_update_id::text as watermark from doc_checkpoints
              where id = ${previous.checkpoint} or id in
                (select checkpoint_id from project_version_sources where version_id = ${previous.id})`);
            const prior = new Map(refs.map((ref) => [ref.id, ref.watermark]));
            if (
              prior.size === rows.length &&
              rows.every((row) => prior.get(row.id) === row.watermark)
            ) {
              // An export can pin the matching cut under the same capture lock.
              await onUnchanged?.(previous.id, tx);
              return null;
            }
          }
        }
        const checkpoint = async (row: Cut) => {
          if (row.checkpoint && !row.updates) return row.checkpoint;
          const doc = new Y.Doc();
          try {
            applyStoredDoc(doc, { checkpoint: row.base, updates: row.updates ?? [] });
            const [saved] = await tx
              .insert(docCheckpoints)
              .values({
                docId: row.id,
                state: Y.encodeStateAsUpdate(doc),
                uptoUpdateId: BigInt(row.watermark),
              })
              .returning({ id: docCheckpoints.id });
            return saved!.id;
          } finally {
            doc.destroy();
          }
        };
        const [version] = await tx
          .insert(projectVersions)
          .values({
            projectId,
            kind,
            name,
            description,
            createdBy: actor,
            checkpointId: await checkpoint(root),
            createdAt: sql`clock_timestamp()`,
          })
          .returning();
        const sources = [];
        for (const row of rows) {
          if (row !== root)
            sources.push({
              versionId: version!.id,
              docId: row.id,
              checkpointId: await checkpoint(row),
            });
        }
        if (sources.length) await tx.insert(projectVersionSources).values(sources);
        await onCaptured?.(version!.id, tx);
        return version!;
      });
      if (result !== undefined) return result;
    }
    throw new ConflictError("Project documents changed during capture");
  }

  loadProjectVersion(projectId: string, versionId: string): Promise<ProjectSnapshot>;
  loadProjectVersion(
    projectId: string,
    versionId: string,
    maxBytes: number,
  ): Promise<ProjectSnapshot | null>;
  async loadProjectVersion(projectId: string, versionId: string, maxBytes?: number) {
    return this.db.transaction(
      async (tx) => {
        // Bound the entire snapshot before fetching any bytea into the API process.
        if (maxBytes !== undefined) {
          const { rows } = await tx.execute<{ bytes: string }>(sql`
            select sum(octet_length(c.state))::text as bytes from project_versions v
            join lateral (
              select v.checkpoint_id union all
              select checkpoint_id from project_version_sources where version_id=v.id
            ) refs on true join doc_checkpoints c on c.id=refs.checkpoint_id
            where v.project_id=${projectId} and v.id=${versionId}`);
          if (Number(rows[0]?.bytes) > maxBytes) return null;
        }
        return readSnapshot(tx, projectId, versionId);
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }
}

export type ProjectSnapshot = Awaited<ReturnType<typeof readSnapshot>>;
export async function readSnapshot(tx: Pick<Db, "select">, projectId: string, versionId: string) {
  const [root] = await tx
    .select({ docId: docCheckpoints.docId, state: docCheckpoints.state })
    .from(projectVersions)
    .innerJoin(docCheckpoints, eq(docCheckpoints.id, projectVersions.checkpointId))
    .innerJoin(
      docs,
      and(eq(docs.id, docCheckpoints.docId), eq(docs.ownerId, projectId), eq(docs.kind, "project")),
    )
    .where(and(eq(projectVersions.id, versionId), eq(projectVersions.projectId, projectId)));
  if (!root) throw new NotFoundError("Project version not found");
  const sources = await tx
    .select({ docId: projectVersionSources.docId, state: docCheckpoints.state })
    .from(projectVersionSources)
    .innerJoin(docCheckpoints, eq(docCheckpoints.id, projectVersionSources.checkpointId))
    .innerJoin(
      docs,
      and(
        eq(docs.id, docCheckpoints.docId),
        eq(docs.ownerId, projectId),
        eq(docs.parentDocId, root.docId),
      ),
    )
    .where(
      and(
        eq(projectVersionSources.versionId, versionId),
        eq(projectVersionSources.docId, docCheckpoints.docId),
      ),
    );
  return { root, sources: new Map(sources.map((row) => [row.docId, row.state])) };
}
