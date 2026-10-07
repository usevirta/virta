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
import { removeSubtreesBypassingLocks } from "./node-ops";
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
 * Runs in the same user transaction that adds the page entry, so what it writes (a frame showing
 * the new page) and the entry are one undo step.
 */
export type WithinPageTransaction = (page: Page) => void;

function addInTransaction(
  context: PageOpsContext,
  page: Page,
  within: WithinPageTransaction | undefined,
): Page {
  const added = Page.parse(page);
  transact(context.project.doc, "user", () => {
    addPage(context.project, added, "user");
    within?.(added);
  });
  return added;
}

/**
 * Creates a page: the API creates its source subdocument first, then the entry is added to the
 * project document. If the entry cannot be written, the unreferenced subdocument is harmless.
 */
export async function createPage(
  context: PageOpsContext,
  input: NewPage,
  within?: WithinPageTransaction,
): Promise<Page> {
  assertCanEdit(context.role);
  const sourceDocId = await context.api.create(context.projectId);
  return addInTransaction(
    context,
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
    within,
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
  within?: WithinPageTransaction,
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
  return addInTransaction(context, copy, within);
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
      const frameIds = impact.frames
        .filter((frame) => frame.boardId === boardId)
        .map((frame) => frame.nodeId);
      removeSubtreesBypassingLocks(project, boardId, frameIds);
    }
    for (const snapshotId of impact.snapshots) project.snapshots.delete(snapshotId, "user");
    project.pages.delete(pageId, "user");
  });
  return impact;
}
