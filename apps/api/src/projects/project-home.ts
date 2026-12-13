import { projectDoc } from "@virta/schema";
import {
  applyStoredDoc,
  docs,
  docUpdates,
  users,
  frameThumbnails,
  docCheckpoints,
  type Db,
} from "@virta/schema/db";
import { and, asc, desc, eq, gt, inArray, isNotNull, max, or } from "drizzle-orm";
import * as Y from "yjs";

// A cold cover still needs a frame ID so the thumbnail GET can enqueue or retry it.
export function coverFrameId(frames: readonly string[], root: string, covers: ReadonlySet<string>) {
  return frames.find((id) => covers.has(root + "/" + id)) ?? frames[0] ?? null;
}

export function frameIds(state: Parameters<typeof applyStoredDoc>[1]) {
  const doc = new Y.Doc();
  try {
    applyStoredDoc(doc, state);
    const { boards } = projectDoc(doc);
    return boards.ids().flatMap((id) => {
      const nodes = boards.at(id)?.record("nodes");
      return nodes?.ids().filter((key) => nodes.at(key)?.get("type") === "frame") ?? [];
    });
  } finally {
    doc.destroy();
  }
}

type Summary = { id: string; rootDocId: string; createdAt: string; revision: string };

// Cache only frame ids, never the document or user-specific access. A checkpoint or
// root update changes the revision. Thumbnail availability can change independently.
export class ProjectHome {
  private frames = new Map<string, ReturnType<typeof frameIds>>();
  constructor(private readonly db: Db) {}

  // Read only changed roots, in bounded batches. Frames live in the boards
  // document and need not have a thumbnail yet.
  private async readFrames(projects: Summary[]) {
    const found = new Map<string, ReturnType<typeof frameIds>>();
    const missing = projects.filter(({ rootDocId, revision }) => {
      const cached = this.frames.get(rootDocId + "/" + revision);
      if (cached) found.set(rootDocId + "/" + revision, cached);
      return !cached;
    });
    for (let i = 0; i < missing.length; i += 16) {
      const batch = missing.slice(i, i + 16);
      const checkpoints = await this.db
        .selectDistinctOn([docCheckpoints.docId], {
          id: docCheckpoints.docId,
          state: docCheckpoints.state,
          upto: docCheckpoints.uptoUpdateId,
        })
        .from(docCheckpoints)
        .where(
          inArray(
            docCheckpoints.docId,
            batch.map((p) => p.rootDocId),
          ),
        )
        .orderBy(
          docCheckpoints.docId,
          desc(docCheckpoints.uptoUpdateId),
          desc(docCheckpoints.createdAt),
        );
      const latest = new Map(checkpoints.map((row) => [row.id, row]));
      const updates = await this.db
        .select({ id: docUpdates.docId, update: docUpdates.update })
        .from(docUpdates)
        .where(
          or(
            ...batch.map(({ rootDocId }) =>
              and(
                eq(docUpdates.docId, rootDocId),
                gt(docUpdates.id, latest.get(rootDocId)?.upto ?? 0n),
              ),
            ),
          ),
        )
        .orderBy(asc(docUpdates.id));
      for (const { rootDocId, revision } of batch) {
        const ids = frameIds({
          checkpoint: latest.get(rootDocId)?.state ?? null,
          updates: updates.filter((row) => row.id === rootDocId).map((row) => row.update),
        });
        found.set(rootDocId + "/" + revision, ids);
        if (this.frames.size >= 512) this.frames.clear();
        this.frames.set(rootDocId + "/" + revision, ids);
      }
    }
    return found;
  }

  async enrich<T extends Summary>(projects: T[]) {
    if (!projects.length) return [];
    const edits = await this.db
      .select({
        projectId: docs.ownerId,
        name: users.name,
        id: users.id,
        at: max(docUpdates.createdAt),
      })
      .from(docs)
      .innerJoin(docUpdates, eq(docUpdates.docId, docs.id))
      .leftJoin(users, and(eq(docUpdates.actorKind, "user"), eq(users.id, docUpdates.actorId)))
      .where(
        and(
          inArray(
            docs.ownerId,
            projects.map((p) => p.id),
          ),
          inArray(docs.kind, ["project", "page", "component"]),
        ),
      )
      .groupBy(docs.ownerId, users.id, users.name)
      .orderBy(desc(max(docUpdates.createdAt)));
    const thumbnails = await this.db
      .select({ root: frameThumbnails.rootDocId, frame: frameThumbnails.frameId })
      .from(frameThumbnails)
      .where(
        and(
          inArray(
            frameThumbnails.rootDocId,
            projects.map((p) => p.rootDocId),
          ),
          isNotNull(frameThumbnails.objectKey),
        ),
      );
    const covers = new Set(thumbnails.map((row) => row.root + "/" + row.frame));
    const activity = new Map<string, typeof edits>();
    for (const edit of edits) {
      const group = activity.get(edit.projectId) ?? [];
      group.push(edit);
      activity.set(edit.projectId, group);
    }
    const roots = await this.readFrames(projects);
    const result = [];
    for (const { revision, ...project } of projects) {
      const frames = roots.get(project.rootDocId + "/" + revision) ?? [];
      const history = activity.get(project.id) ?? [];
      result.push({
        ...project,
        editedAt: history[0]?.at?.toISOString() ?? project.createdAt,
        editors: history.flatMap(({ id, name }) => (id && name ? [{ id, name }] : [])).slice(0, 4),
        frameCount: frames.length,
        coverFrameId: coverFrameId(frames, project.rootDocId, covers),
      });
    }
    return result;
  }
}
