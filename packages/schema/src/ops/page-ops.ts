import * as Y from "yjs";
import { z } from "zod";
import {
  addPage,
  can,
  ForbiddenError,
  newId,
  NotFoundError,
  Page,
  transact,
  type AssetId,
  type BoardId,
  type DocId,
  type NodeId,
  type PageId,
  type PageKind,
  type ProjectDocAccessor,
  type ProjectRole,
  type SnapshotId,
} from "../index";
import {
  layoutPageMeta,
  orderedTags,
  PAGE_META_TAGS,
  PAGE_TITLE,
  tagKeysAfter,
} from "../ydoc/page-meta";
import { removeSubtreesBypassingLocks } from "./node-ops";
import { keysBetween, zTag } from "./z-order";

/** Server side of page sources: the API creates the subdocument and returns its `docs.id`. */
export type PageSourcesApi = {
  create: (projectId: string) => Promise<DocId>;
  duplicate: (projectId: string, sourceDocId: DocId) => Promise<DocId>;
};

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

type PageEdit = Pick<PageOpsContext, "role" | "project">;

function addInTransaction(
  context: PageEdit,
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
  context: PageEdit & { projectId: string; api: Pick<PageSourcesApi, "duplicate"> },
  pageId: PageId,
  name: string,
  within?: WithinPageTransaction,
  publish?: (commit: (live: PageEdit) => Page) => Promise<Page>,
): Promise<Page> {
  assertCanEdit(context.role);
  const source = readPage(context.project, pageId);
  if (!source) throw new NotFoundError(`Page ${pageId} not found`);
  const sourceDocId = await context.api.duplicate(context.projectId, source.sourceDocId);
  // A remote writer publishes synchronously inside its acknowledged root transaction.
  const commit = (live: PageEdit) => {
    assertCanEdit(live.role);
    const current = readPage(live.project, pageId);
    if (!current || current.sourceDocId !== source.sourceDocId)
      throw new NotFoundError("Original page changed");
    const copy: Page = {
      id: newId<"PageId">(),
      name,
      sourceDocId,
      meta: current.meta,
      attachments: current.attachments,
      datasets: current.datasets,
      kind: current.kind,
      deterministic: current.deterministic,
      ...(current.allowFrames && { allowFrames: true }),
    };
    return addInTransaction(live, copy, within);
  };
  return publish ? publish(commit) : commit(context);
}

/** Renames a page; false when the page is gone. */
export function renamePage(context: PageEdit, pageId: PageId, name: string): boolean {
  assertCanEdit(context.role);
  const page = context.project.pages.at(pageId);
  if (!page) return false;
  page.set("name", name, "user");
  return true;
}

/** Longest page title and meta tag field kept; longer input is cut. */
export const MAX_PAGE_META_LENGTH = 2000;
/** Most meta tags a page keeps. */
export const MAX_PAGE_META_TAGS = 50;

export type { PageMetaTag } from "../ydoc/page-meta";

/** Writes one plain field of a page entry, last writer wins. */
function writePageField<K extends "kind" | "deterministic" | "allowFrames">(
  context: PageEdit,
  pageId: PageId,
  key: K,
  value: Page[K],
): boolean {
  assertCanEdit(context.role);
  const entry = context.project.pages.at(pageId);
  if (!entry || readPage(context.project, pageId)?.[key] === value) return false;
  transact(context.project.doc, "user", () => {
    entry.set(key, value, "user");
  });
  return true;
}

/** Sets the page type (screen, email, fragment); false when the page is gone or unchanged. */
export function setPageKind(context: PageEdit, pageId: PageId, kind: PageKind): boolean {
  return writePageField(context, pageId, "kind", kind);
}

/** Turns deterministic replay (Date, random, timers; 05) on or off for the page. */
export function setPageDeterministic(
  context: PageEdit,
  pageId: PageId,
  deterministic: boolean,
): boolean {
  return writePageField(context, pageId, "deterministic", deterministic);
}

/** Allows nested frames for this page. Turning them off removes the optional field. */
export function setPageAllowFrames(context: PageEdit, pageId: PageId, value: boolean): boolean {
  return writePageField(context, pageId, "allowFrames", value ? true : undefined);
}

/**
 * Edits the meta of a page in one user transaction, on the state as it is inside it (a remote
 * change applied since the caller read is never overwritten). The page is laid out per field
 * first when it is not yet (see `layoutPageMeta`). `edit` reports whether it changed anything.
 */
function editPageMeta(
  context: PageEdit,
  pageId: PageId,
  edit: (page: Y.Map<unknown>, tags: Y.Map<unknown>) => boolean,
): boolean {
  assertCanEdit(context.role);
  let changed = false;
  transact(context.project.doc, "user", () => {
    const page: unknown = context.project.pages.y.get(pageId);
    if (!(page instanceof Y.Map)) return;
    layoutPageMeta(page);
    const tags: unknown = page.get(PAGE_META_TAGS);
    if (tags instanceof Y.Map) changed = edit(page, tags);
  });
  return changed;
}

const cut = (value: string) => value.slice(0, MAX_PAGE_META_LENGTH);

/** Sets the document `<title>` of the page; blank removes it. Tags are not touched. */
export function setPageTitle(context: PageEdit, pageId: PageId, title: string): boolean {
  const next = cut(title.trim());
  return editPageMeta(context, pageId, (page) => {
    if (next === "") {
      if (!page.has(PAGE_TITLE)) return false;
      page.delete(PAGE_TITLE);
      return true;
    }
    if (page.get(PAGE_TITLE) === next) return false;
    page.set(PAGE_TITLE, next);
    return true;
  });
}

/**
 * Adds a meta tag after the last one; returns its id, or null when the page is gone or already
 * has `MAX_PAGE_META_TAGS` tags.
 */
export function addPageMetaTag(
  context: PageEdit,
  pageId: PageId,
  tag: { name: string; content: string } = { name: "", content: "" },
): string | null {
  const id = newId();
  const added = editPageMeta(context, pageId, (_, tags) => {
    const current = orderedTags(tags);
    if (current.length >= MAX_PAGE_META_TAGS) return false;
    const [order = "V"] = tagKeysAfter(current.at(-1)?.order ?? "", 1, zTag(context.project.doc));
    tags.set(
      id,
      new Y.Map<unknown>([
        ["name", cut(tag.name)],
        ["content", cut(tag.content)],
        ["order", order],
      ]),
    );
    return true;
  });
  return added ? id : null;
}

/** Changes the name and/or content of one meta tag; false when it is gone or unchanged. */
export function setPageMetaTag(
  context: PageEdit,
  pageId: PageId,
  tagId: string,
  patch: { name?: string; content?: string },
): boolean {
  return editPageMeta(context, pageId, (_, tags) => {
    const entry: unknown = tags.get(tagId);
    if (!(entry instanceof Y.Map)) return false;
    let changed = false;
    for (const field of ["name", "content"] as const) {
      const value = patch[field];
      if (value === undefined || entry.get(field) === cut(value)) continue;
      entry.set(field, cut(value));
      changed = true;
    }
    return changed;
  });
}

/** Removes one meta tag; false when it is already gone. */
export function removePageMetaTag(context: PageEdit, pageId: PageId, tagId: string): boolean {
  return editPageMeta(context, pageId, (_, tags) => {
    if (!tags.has(tagId)) return false;
    tags.delete(tagId);
    return true;
  });
}

/**
 * Moves one meta tag right before `beforeId` (null: to the end). Only the moved tag's order key
 * is written, unless the keys around the gap tie (bad data), when the tags from there on are
 * re-keyed.
 */
export function movePageMetaTag(
  context: PageEdit,
  pageId: PageId,
  tagId: string,
  beforeId: string | null,
): boolean {
  return editPageMeta(context, pageId, (_, tags) => {
    const current = orderedTags(tags);
    const moved = current.find((entry) => entry.id === tagId);
    if (!moved || beforeId === tagId) return false;
    const rest = current.filter((entry) => entry !== moved);
    const at = beforeId === null ? rest.length : rest.findIndex((entry) => entry.id === beforeId);
    if (at === -1) return false;
    const next = [...rest.slice(0, at), moved, ...rest.slice(at)];
    if (next.every((entry, index) => entry === current[index])) return false;
    const low = rest[at - 1]?.order ?? "";
    const high = rest[at]?.order ?? null;
    const tag = zTag(context.project.doc);
    if (high === null || low < high) {
      moved.map.set("order", keysBetween(low, high, 1, tag)[0] ?? "V");
      return true;
    }
    const from = next.slice(at);
    keysBetween(low, null, from.length, tag).forEach((order, index) => {
      from[index]?.map.set("order", order);
    });
    return true;
  });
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
export function deletePage(context: PageEdit, pageId: PageId): PageDeletionImpact | null {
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

/**
 * Edits the attachments of a page (04 · Page structure: files the page reads, such as JSON data)
 * in one user transaction, on the list as it is inside it. `edit` reports whether it changed it.
 * The list is created with the page (`addPage` lays it out as a Y.Array) and never here: two
 * peers each creating a missing list would keep only one of them, losing the other's additions.
 */
function editPageAttachments(
  context: Pick<PageOpsContext, "role" | "project">,
  pageId: PageId,
  edit: (attachments: Y.Array<unknown>) => boolean,
): boolean {
  assertCanEdit(context.role);
  let changed = false;
  transact(context.project.doc, "user", () => {
    const page: unknown = context.project.pages.y.get(pageId);
    if (!(page instanceof Y.Map)) return;
    const attachments: unknown = page.get("attachments");
    if (attachments instanceof Y.Array) changed = edit(attachments as Y.Array<unknown>);
  });
  return changed;
}

/** Attaches an asset to a page, last; false when the page is gone or already has it. */
export function addPageAttachment(
  context: Pick<PageOpsContext, "role" | "project">,
  pageId: PageId,
  assetId: AssetId,
): boolean {
  return editPageAttachments(context, pageId, (attachments) => {
    if (attachments.toArray().includes(assetId)) return false;
    attachments.push([assetId]);
    return true;
  });
}

/** Detaches an asset from a page (the asset stays); false when it was not attached. */
export function removePageAttachment(context: PageEdit, pageId: PageId, assetId: AssetId): boolean {
  return editPageAttachments(context, pageId, (attachments) => {
    let removed = false;
    // From the end, so the indexes still to visit stay valid; peers may have added it twice.
    for (let index = attachments.length - 1; index >= 0; index--) {
      if (attachments.get(index) !== assetId) continue;
      attachments.delete(index, 1);
      removed = true;
    }
    return removed;
  });
}
