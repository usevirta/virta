import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { cx } from "../../ui";
import { useCameraStore } from "../camera-hooks";
import { clientToScreen, screenToBoard, type Point } from "../coords";
import { useSelfUserId } from "../whiteboard/author";
import { placeSticky } from "./sticky-tool";
import type { ToolId, ToolStore } from "./tool-store";
import type { SelectionStore } from "../selection/selection-store";
import type { TextEditStore } from "../whiteboard/text-edit";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import "../frame/frame-layers.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  selection: SelectionStore;
  tools: ToolStore;
  edits: TextEditStore;
  /** The active tool when it is one this layer handles and the user can edit; null otherwise. */
  tool: ToolId | null;
};

/** The whiteboard tools this layer handles. */
export const WHITEBOARD_TOOLS: ReadonlySet<ToolId> = new Set(["sticky"]);

/**
 * Creation tools of whiteboard nodes (10 · Whiteboard). A click with the sticky tool adds a
 * sticky under the pointer; the new node is selected, the tool goes back to select and the text
 * editor opens on it.
 */
export function WhiteboardToolLayer({ project, boardId, selection, tools, edits, tool }: Props) {
  const camera = useCameraStore();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ id: number; start: Point } | null>(null);
  const author = useSelfUserId();

  const toBoard = (event: { clientX: number; clientY: number }): Point => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    const screen = clientToScreen(
      { x: event.clientX, y: event.clientY },
      rect ?? { left: 0, top: 0 },
    );
    return screenToBoard(screen, camera.getSnapshot());
  };

  const finish = (id: NodeId, editText: boolean) => {
    tools.reset();
    selection.set([id]);
    if (editText) edits.open(id);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (tool === null || event.button !== 0) return;
    press.current = { id: event.pointerId, start: toBoard(event) };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone (synthetic or cancelled): the click still works without capture.
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (current?.id !== event.pointerId || tool === null) return;
    press.current = null;
    if (tool === "sticky") {
      finish(placeSticky(project, boardId, current.start, author).id, true);
    }
  };

  return (
    <div
      ref={surfaceRef}
      className={cx("ftl", tool !== null && "ftl--active")}
      data-tool-layer="whiteboard"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        press.current = null;
      }}
    />
  );
}
