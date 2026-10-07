import {
  addNode,
  FrameNode,
  newId,
  NotFoundError,
  type BoardId,
  type Breakpoint,
  type NodeId,
  type Page,
  type PageId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  defaultBreakpointOf,
  readBreakpointSettings,
  type BreakpointSettings,
} from "../../doc/breakpoint-ops";
import { createPage, type PageOpsContext } from "../../doc/page-ops";

/** Node height of an auto-height frame until its document has been measured. */
export const AUTO_FRAME_HEIGHT = 900;

/** Used only when a project has no breakpoint at all (a corrupt document). */
const FALLBACK_WIDTH = 1440;

export type Point = { x: number; y: number };
export type FrameRect = Point & { w: number; h: number };

type FrameSize = Pick<FrameNode, "viewport" | "w" | "h">;

/** Viewport and node size of a frame created at a breakpoint (height auto unless it has one). */
export function frameSizeFor(breakpoint: Breakpoint | undefined): FrameSize {
  if (!breakpoint) {
    return {
      viewport: { width: FALLBACK_WIDTH, height: "auto" },
      w: FALLBACK_WIDTH,
      h: AUTO_FRAME_HEIGHT,
    };
  }
  return {
    viewport: {
      breakpointId: breakpoint.id,
      width: breakpoint.width,
      height: breakpoint.height ?? "auto",
    },
    w: breakpoint.width,
    h: breakpoint.height ?? AUTO_FRAME_HEIGHT,
  };
}

/** The size a frame has at the project's default breakpoint. */
export function defaultFrameSize(settings: BreakpointSettings): FrameSize {
  return frameSizeFor(defaultBreakpointOf(settings));
}

function baseFrame(id: NodeId, pageId: PageId, at: Point, size: FrameSize): FrameNode {
  return {
    id,
    type: "frame",
    x: Math.round(at.x),
    y: Math.round(at.y),
    w: size.w,
    h: size.h,
    rotation: 0,
    locked: false,
    pageId,
    snapshotId: null,
    viewport: size.viewport,
    clip: true,
  };
}

/**
 * Frame that shows an existing page at the default breakpoint, with its top-left corner at `at`
 * (the drop point of a page dragged from the pages panel). One user transaction.
 */
export function createFrameFromPage(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: { pageId: PageId; at: Point },
): FrameNode {
  if (!project.pages.has(input.pageId)) throw new NotFoundError(`Page ${input.pageId} not found`);
  const size = defaultFrameSize(readBreakpointSettings(project));
  const frame = baseFrame(newId<"NodeId">(), input.pageId, input.at, size);
  return FrameNode.parse(addNode(project, boardId, frame, "user"));
}

export type NewPageFrame = { page: Page; frame: FrameNode };

/**
 * The frame tool: creates an empty page and a frame of the dragged size (a custom viewport, fixed
 * height). The page entry and the frame are added in one transaction after the API created the
 * page sources, so one undo removes both and no page is left behind without a frame; the source
 * subdocument the API created stays unreferenced, which is harmless (same order as page creation).
 */
export async function createFrameWithNewPage(
  context: PageOpsContext,
  boardId: BoardId,
  input: { rect: FrameRect; pageName: string },
): Promise<NewPageFrame> {
  const { project } = context;
  if (!project.boards.at(boardId)) throw new NotFoundError(`Board ${boardId} not found`);
  const width = Math.max(1, Math.round(input.rect.w));
  const height = Math.max(1, Math.round(input.rect.h));
  const made: { frame?: FrameNode } = {};
  const page = await createPage(context, { name: input.pageName }, (added) => {
    const frame = baseFrame(newId<"NodeId">(), added.id, input.rect, {
      viewport: { width, height },
      w: width,
      h: height,
    });
    made.frame = FrameNode.parse(addNode(project, boardId, frame, "user"));
  });
  if (!made.frame) throw new Error("The frame was not created");
  return { page, frame: made.frame };
}
