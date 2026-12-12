import {
  FrameNode,
  transact,
  type BoardId,
  type CollectionId,
  type ModeId,
  type NodeId,
  type PageId,
  type ProjectDocAccessor,
  type StyleId,
} from "../index";
import { readBreakpointSettings } from "./breakpoint-ops";
import { MAX_SIZE } from "./geometry";

/** A frame as stored on the board, validated (nodes come from peers); null when missing or not a frame. */
export function readFrameNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
): FrameNode | null {
  const parsed = FrameNode.safeParse(project.boards.at(boardId)?.record("nodes")?.get(id));
  return parsed.success ? parsed.data : null;
}

function frameAccessor(project: ProjectDocAccessor, boardId: BoardId, id: NodeId) {
  const node = project.boards.at(boardId)?.record("nodes")?.at(id);
  return node?.get("type") === "frame" ? node : undefined;
}

const validSize = (value: number) => Number.isFinite(value) && value >= 1 && value <= MAX_SIZE;

/** Writes frame fields in one user transaction, so a property change is one undo step. */
function write(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  patch: Partial<FrameNode>,
): void {
  const node = frameAccessor(project, boardId, id);
  if (!node) return;
  transact(project.doc, "user", () => {
    node.update(patch, "user");
  });
}

/** Shows another page in the frame; the snapshot belongs to the old page, so it resets to default. */
export function setFramePage(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  pageId: PageId,
): boolean {
  if (!readFrameNode(project, boardId, id) || !project.pages.has(pageId)) return false;
  write(project, boardId, id, { pageId, snapshotId: null });
  return true;
}

/**
 * Binds the frame to a project breakpoint: it takes the breakpoint width (and its height when the
 * breakpoint has one). Locked frames keep their size.
 */
export function setFrameBreakpoint(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  breakpointId: string,
): boolean {
  const frame = readFrameNode(project, boardId, id);
  const breakpoint = readBreakpointSettings(project).breakpoints.find(
    (entry) => entry.id === breakpointId,
  );
  if (!frame || !breakpoint || frame.locked) return false;
  const height = breakpoint.height ?? frame.viewport.height;
  write(project, boardId, id, {
    viewport: { breakpointId, width: breakpoint.width, height },
    w: breakpoint.width,
    ...(breakpoint.height === undefined ? {} : { h: breakpoint.height }),
  });
  return true;
}

/** A custom width: the frame leaves its breakpoint. */
export function setFrameWidth(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  width: number,
): boolean {
  const frame = readFrameNode(project, boardId, id);
  if (!frame || frame.locked || !validSize(width)) return false;
  const next = Math.round(width);
  write(project, boardId, id, {
    viewport: { width: next, height: frame.viewport.height },
    w: next,
  });
  return true;
}

/** A fixed height (px) or `auto`, which follows the rendered document (03 · Frame). */
export function setFrameHeight(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  height: number | "auto",
): boolean {
  const frame = readFrameNode(project, boardId, id);
  if (!frame || frame.locked) return false;
  if (height === "auto") {
    write(project, boardId, id, { viewport: { ...frame.viewport, height: "auto" } });
    return true;
  }
  if (!validSize(height)) return false;
  const next = Math.round(height);
  write(project, boardId, id, { viewport: { ...frame.viewport, height: next }, h: next });
  return true;
}

export function setFrameClip(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  clip: boolean,
): boolean {
  if (!readFrameNode(project, boardId, id)) return false;
  write(project, boardId, id, { clip });
  return true;
}

/** The dataset of a template page the frame shows (03 · Template pages); undefined: the first. */
export function setFrameDataset(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  dataset: string | undefined,
): boolean {
  if (!readFrameNode(project, boardId, id)) return false;
  write(project, boardId, id, { dataset });
  return true;
}

/**
 * The token modes the frame shows (08 · "Change variable mode"), as a whole: collections left out
 * go back to "auto", which follows the board preview, so writing the modes of the collections
 * that still exist drops stale ones. A frame with no forced mode keeps no `modes`.
 */
export function setFrameModes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  modes: Readonly<Partial<Record<CollectionId, ModeId>>>,
): boolean {
  if (!readFrameNode(project, boardId, id)) return false;
  const next = Object.fromEntries(
    Object.entries(modes).filter(
      (entry): entry is [CollectionId, ModeId] => entry[1] !== undefined,
    ),
  ) as Record<CollectionId, ModeId>;
  write(project, boardId, id, { modes: Object.keys(next).length > 0 ? next : undefined });
  return true;
}

/**
 * The grid style the frame shows as an overlay (08 · Grid style), or null to hide it: a hidden
 * overlay keeps no `gridOverlay`. Not geometry, so a locked frame takes it too.
 */
export function setFrameGridOverlay(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  styleId: StyleId | null,
): boolean {
  if (!readFrameNode(project, boardId, id)) return false;
  write(project, boardId, id, { gridOverlay: styleId ?? undefined });
  return true;
}
