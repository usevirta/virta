import {
  addNode,
  FrameNode,
  newId,
  NotFoundError,
  transact,
  type Action,
  type SnapshotId,
  type BoardId,
  type DocOrigin,
  type Breakpoint,
  type NodeId,
  type Page,
  type ProjectDocAccessor,
} from "../index";
import { readBoardNodes } from "./board-nodes";
import { readBreakpointSettings } from "./breakpoint-ops";
import { readFrameNode } from "./frame-ops";
import { type Rect } from "./geometry";
import { boundsOf } from "./geometry";
import { duplicatePage, type PageOpsContext } from "./page-ops";
import { createSnapshot, setFrameSnapshot } from "./snapshot-ops";

/** Space left between a frame and the copies placed next to it, in board units. */
export const FRAME_GAP = 160;

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Bounds of every node of the board (rotation included): what a copy must not land on. */
function obstaclesOf(project: ProjectDocAccessor, boardId: BoardId): Rect[] {
  return readBoardNodes(project, boardId).map((node) => boundsOf(node.box));
}

/**
 * Moves a rectangle to the right, past whatever it overlaps, until the spot is free. Each move
 * jumps beyond an obstacle, so it always ends; the rows of frames stay aligned on their top edge.
 */
function freeSpot(rect: Rect, obstacles: readonly Rect[]): Rect {
  let spot = rect;
  for (;;) {
    const hit = obstacles
      .filter((other) => overlaps(spot, other))
      .reduce<Rect | null>(
        (far, other) => (far && far.x + far.w >= other.x + other.w ? far : other),
        null,
      );
    if (!hit) return spot;
    spot = { ...spot, x: hit.x + hit.w + FRAME_GAP };
  }
}

/** A copy of the frame under a new id: unrotated and unlocked, with `patch` applied and its name kept or not. */
function copyOf(source: FrameNode, patch: Partial<FrameNode>, keepName: boolean): FrameNode {
  const { name, ...rest } = source;
  return FrameNode.parse({
    ...rest,
    ...(keepName && name !== undefined ? { name } : {}),
    ...patch,
    id: newId<"NodeId">(),
    rotation: 0,
    locked: false,
  });
}

/** Height of the copy at a breakpoint: the breakpoint's own, or the source frame's (auto included). */
function heightAt(source: FrameNode, breakpoint: Breakpoint): Pick<FrameNode, "h" | "viewport"> {
  const height = breakpoint.height ?? source.viewport.height;
  return {
    h: breakpoint.height ?? source.h,
    viewport: { breakpointId: breakpoint.id, width: breakpoint.width, height },
  };
}

/**
 * "Duplicate as breakpoint" (03 · Frame): adds a frame of the same page and snapshot for each
 * project breakpoint that is not already shown in the source frame's row (the frame itself and
 * the frames of that page and snapshot lined up beside it). The copies go side by side to the right
 * of the row, in the order of the project breakpoints, `FRAME_GAP` apart, and move further right
 * wherever a node of the board is in the way. One transaction; returns the new frames.
 */
export function duplicateFrameAsBreakpoints(
  project: ProjectDocAccessor,
  boardId: BoardId,
  frameId: NodeId,
  origin: DocOrigin = "user",
): FrameNode[] {
  const source = readFrameNode(project, boardId, frameId);
  if (!source) return [];
  const nodes = project.boards.at(boardId)?.record("nodes");
  const row = [source];
  for (const id of nodes?.ids() ?? []) {
    const other = id === frameId ? null : readFrameNode(project, boardId, id);
    const sameBand =
      other !== null && other.y < source.y + source.h && source.y < other.y + other.h;
    if (
      other &&
      sameBand &&
      other.pageId === source.pageId &&
      other.snapshotId === source.snapshotId
    ) {
      row.push(other);
    }
  }
  const shown = new Set(row.map((frame) => frame.viewport.breakpointId));
  const missing = readBreakpointSettings(project).breakpoints.filter(
    (entry) => !shown.has(entry.id),
  );
  if (missing.length === 0) return [];

  const obstacles = obstaclesOf(project, boardId);
  let x = Math.max(...row.map((frame) => frame.x + frame.w)) + FRAME_GAP;
  const created: FrameNode[] = [];
  for (const breakpoint of missing) {
    const size = heightAt(source, breakpoint);
    const spot = freeSpot({ x, y: source.y, w: breakpoint.width, h: size.h }, obstacles);
    created.push(copyOf(source, { ...size, x: spot.x, y: spot.y, w: breakpoint.width }, true));
    obstacles.push(spot);
    x = spot.x + spot.w + FRAME_GAP;
  }
  transact(project.doc, origin, () => {
    for (const frame of created) addNode(project, boardId, frame, origin);
  });
  return created;
}

export type DuplicatedPage = { page: Page; frame: FrameNode };

/**
 * "Duplicate page" from a frame (03 · Frame): forks the frame's page (M1-07, vids kept) and adds a
 * frame of the fork next to the original, same viewport and size. The snapshots belong to the
 * original page, so the new frame shows the default state. The page entry and the frame are added
 * in one transaction, so one undo removes both.
 */
export async function duplicateFramePage(
  context: PageOpsContext,
  boardId: BoardId,
  frameId: NodeId,
  name: string,
): Promise<DuplicatedPage> {
  const { project } = context;
  const source = readFrameNode(project, boardId, frameId);
  if (!source) throw new NotFoundError(`Frame ${frameId} not found`);
  const made: { frame?: FrameNode } = {};
  const page = await duplicatePage(context, source.pageId, name, (added) => {
    made.frame = addCopiedPageFrame(project, boardId, source, added.id);
  });
  if (!made.frame) throw new Error("The frame was not created");
  return { page, frame: made.frame };
}

/** Places the frame of a fork in the transaction that publishes its page entry. */
export function addCopiedPageFrame(
  project: ProjectDocAccessor,
  boardId: BoardId,
  source: FrameNode,
  pageId: Page["id"],
  origin: DocOrigin = "user",
): FrameNode {
  const spot = freeSpot(
    { x: source.x + source.w + FRAME_GAP, y: source.y, w: source.w, h: source.h },
    obstaclesOf(project, boardId),
  );
  const copy = copyOf(source, { pageId: pageId, snapshotId: null, x: spot.x, y: spot.y }, false);
  return FrameNode.parse(addNode(project, boardId, copy, origin));
}

/** A sibling showing the same state and viewport, clear of the board's existing nodes. */
export function duplicateStateFrame(project: ProjectDocAccessor, boardId: BoardId, id: NodeId) {
  const source = readFrameNode(project, boardId, id);
  if (!source) return null;
  const spot = freeSpot(
    { ...source, x: source.x + source.w + FRAME_GAP },
    obstaclesOf(project, boardId),
  );
  return FrameNode.parse(
    addNode(project, boardId, copyOf(source, { x: spot.x, y: spot.y }, true), "user"),
  );
}

export function saveRecordedState(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  pageId: Page["id"],
  name: string,
  actions: Action[],
  alreadyDuplicated: boolean,
  snapshotId?: SnapshotId,
) {
  const source = readFrameNode(project, boardId, id);
  if (!source || source.pageId !== pageId) return null;
  let result: NodeId | null = null;
  transact(project.doc, "user", () => {
    const snapshot = createSnapshot(project, { id: snapshotId, pageId, name, actions });
    if (!snapshot) return;
    const frame = alreadyDuplicated ? source : duplicateStateFrame(project, boardId, id);
    if (frame && setFrameSnapshot(project, boardId, frame.id, snapshot.id)) result = frame.id;
  });
  return result as NodeId | null;
}
