import { z } from "zod";
import { readPageLabel } from "../frame/frame-props";
import type { BoardId, Flow, PageId, ProjectDocAccessor } from "@virta/schema";

const FrameFields = z.object({
  type: z.literal("frame"),
  pageId: z.string(),
  name: z.string().optional(),
});

/**
 * What a frame is called in prototype lists: the name of the page it shows (its own name when the
 * page is gone); null when the frame itself is missing.
 */
export function frameTitle(
  project: ProjectDocAccessor,
  boardId: BoardId,
  frameId: string,
): string | null {
  const node = project.boards
    .at(boardId)
    ?.record("nodes")
    ?.get(frameId as never);
  const frame = FrameFields.safeParse(node);
  if (!frame.success) return null;
  return readPageLabel(project, frame.data.pageId as PageId)?.name ?? frame.data.name ?? "";
}

/** The frame a flow leads to; null for the special actions (back, close overlay, open URL). */
export function flowTargetFrame(flow: Flow): string | null {
  return "frameId" in flow.to ? flow.to.frameId : null;
}
