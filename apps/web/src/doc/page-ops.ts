import {
  addPage,
  can,
  DocId,
  ForbiddenError,
  newId,
  NotFoundError,
  Page,
  transact,
  type BoardId,
  type NodeId,
  type PageId,
  type PageKind,
  type ProjectDocAccessor,
  type ProjectRole,
  type SnapshotId,
} from "@virta/schema";
import { z } from "zod";
import type { ApiClient } from "../app/api-client";

/** Server side of page sources: the API creates the subdocument and returns its `docs.id`. */
export type PageSourcesApi = {
  create: (projectId: string) => Promise<DocId>;
  duplicate: (projectId: string, sourceDocId: DocId) => Promise<DocId>;
};

const PageSourceResponse = z.object({ sourceDocId: DocId });

export function pageSourcesApi(api: Pick<ApiClient, "json">): PageSourcesApi {
  return {
    create: async (projectId) =>
      (await api.json("POST", `/projects/${projectId}/pages`, PageSourceResponse)).sourceDocId,
    duplicate: async (projectId, sourceDocId) =>
      (
        await api.json(
          "POST",
          `/projects/${projectId}/pages/${sourceDocId}/duplicate`,
          PageSourceResponse,
        )
      ).sourceDocId,
  };
}

export type PageOpsContext = {
  projectId: string;
  /** The caller's role on the project; page changes need `editProject`. */
  role: ProjectRole;
  project: ProjectDocAccessor;
  api: PageSourcesApi;
};

/** The collab server opens the project doc read-only without `editProject`; refuse before writing locally. */
function assertCanEdit(role: ProjectRole): void {
  if (!can(role, "editProject")) throw new ForbiddenError("Edit rights on the project required");
}

/** Page entry as stored in the document; entries come from peers, so they are validated. */
function readPage(project: ProjectDocAccessor, pageId: PageId): Page | null {
  const parsed = Page.safeParse(project.pages.get(pageId));
  return parsed.success ? parsed.data : null;
}

export type NewPage = { name: string; kind?: PageKind };

/**
 * Creates a page: the API creates its source subdocument first, then the entry is added to the
 * project document. If the entry cannot be written, the unreferenced subdocument is harmless.
 */
export async function createPage(context: PageOpsContext, input: NewPage): Promise<Page> {
  assertCanEdit(context.role);
  const sourceDocId = await context.api.create(context.projectId);
  return addPage(
    context.project,
    {
      id: newId<"PageId">(),
      name: input.name,
      sourceDocId,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: input.kind ?? "screen",
      deterministic: true,
    },
    "user",
  );
}

/**
 * Duplicates a page: its sources are copied server-side (vids preserved, 04 · vid) and the new
 * entry copies the page properties. The wireframe origin is not copied: the fork was not
 * generated from the proposal.
 */
export async function duplicatePage(
  context: PageOpsContext,
  pageId: PageId,
  name: string,
): Promise<Page> {
  assertCanEdit(context.role);
  const source = readPage(context.project, pageId);
  if (!source) throw new NotFoundError(`Page ${pageId} not found`);
  const sourceDocId = await context.api.duplicate(context.projectId, source.sourceDocId);
  const copy: Page = {
    id: newId<"PageId">(),
    name,
    sourceDocId,
    meta: source.meta,
    attachments: source.attachments,
    datasets: source.datasets,
    kind: source.kind,
    deterministic: source.deterministic,
  };
  return addPage(context.project, copy, "user");
}

/** Renames a page; false when the page is gone. */
export function renamePage(context: PageOpsContext, pageId: PageId, name: string): boolean {
  assertCanEdit(context.role);
  const page = context.project.pages.at(pageId);
  if (!page) return false;
  page.set("name", name, "user");
  return true;
}

export type AffectedFrame = { boardId: BoardId; nodeId: NodeId; name: string | undefined };

/** What deleting a page removes along with it; the UI lists it in the confirmation. */
export type PageDeletionImpact = {
  frames: AffectedFrame[];
  snapshots: SnapshotId[];
};

const FrameFields = z.object({
  type: z.literal("frame"),
  pageId: z.string(),
  name: z.string().optional(),
});
const FrameRef = z.object({ frameId: z.string() });

export function pageDeletionImpact(
  project: ProjectDocAccessor,
  pageId: PageId,
): PageDeletionImpact {
  const frames: AffectedFrame[] = [];
  for (const boardId of project.boards.ids()) {
    const nodes = project.boards.at(boardId)?.record("nodes");
    for (const nodeId of nodes?.ids() ?? []) {
      const node = nodes?.at(nodeId)?.y;
      const fields = FrameFields.safeParse({
        type: node?.get("type"),
        pageId: node?.get("pageId"),
        name: node?.get("name"),
      });
      if (fields.success && fields.data.pageId === pageId) {
        frames.push({ boardId, nodeId, name: fields.data.name });
      }
    }
  }
  const snapshots = project.snapshots
    .ids()
    .filter((id) => project.snapshots.at(id)?.y.get("pageId") === pageId);
  return { frames, snapshots };
}

/** Whether a stored flow endpoint (`from` or `to`) points at one of `frames`. */
function touches(value: unknown, frames: ReadonlySet<string>): boolean {
  const ref = FrameRef.safeParse(value);
  return ref.success && frames.has(ref.data.frameId);
}

/**
 * Deletes a page together with the frames that show it (and, as when deleting those frames, their
 * incoming and outgoing flows, starting points and votes) and its snapshots, in one user
 * transaction so a single undo restores everything. The source subdocument is kept: undo and
 * versions point back at it. Returns what was removed, or null when the page is gone.
 */
export function deletePage(context: PageOpsContext, pageId: PageId): PageDeletionImpact | null {
  assertCanEdit(context.role);
  const { project } = context;
  if (!project.pages.has(pageId)) return null;
  const impact = pageDeletionImpact(project, pageId);
  transact(project.doc, "user", () => {
    for (const boardId of new Set(impact.frames.map((frame) => frame.boardId))) {
      const board = project.boards.at(boardId);
      if (!board) continue;
      const removed = new Set<string>();
      const nodes = board.record("nodes");
      const votes = board.object("voting")?.record("votes");
      for (const frame of impact.frames) {
        if (frame.boardId !== boardId) continue;
        removed.add(frame.nodeId);
        nodes?.delete(frame.nodeId, "user");
        if (votes?.has(frame.nodeId)) votes.delete(frame.nodeId, "user");
      }
      const zOrder = board.list("zOrder");
      if (zOrder) {
        const items = zOrder.toArray();
        for (let index = items.length - 1; index >= 0; index--) {
          const item = items[index];
          if (item !== undefined && removed.has(item)) zOrder.delete(index, 1, "user");
        }
      }
      const flows = board.record("flows");
      for (const flowId of flows?.ids() ?? []) {
        const flow = flows?.at(flowId)?.y;
        if (touches(flow?.get("from"), removed) || touches(flow?.get("to"), removed)) {
          flows?.delete(flowId, "user");
        }
      }
      const starts = board.record("startingPoints");
      for (const startId of starts?.ids() ?? []) {
        if (removed.has(String(starts?.at(startId)?.y.get("frameId")))) {
          starts?.delete(startId, "user");
        }
      }
    }
    for (const snapshotId of impact.snapshots) project.snapshots.delete(snapshotId, "user");
    project.pages.delete(pageId, "user");
  });
  return impact;
}
