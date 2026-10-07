import { can, type BoardId, type ProjectDocAccessor } from "@virta/schema";
import { useEffect, useState } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { readBreakpointSettings } from "../../doc/breakpoint-ops";
import { getPageDrag, hasPageDrag } from "../../doc/page-drag";
import { type PageOpsContext } from "../../doc/page-ops";
import { useToast } from "../../ui";
import { useCamera, useCameraStore } from "../camera-hooks";
import { boardToScreen, clientToScreen, screenToBoard, type Point } from "../coords";
import { createFrameFromPage, defaultFrameSize } from "./create-frame";
import type { SelectionStore } from "../selection/selection-store";
import "./frame-layers.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  selection: SelectionStore;
  pageOps: PageOpsContext;
  readOnly: boolean;
};

/**
 * Drop target of the board for a page dragged from the pages panel (03 · Frame): it creates a
 * frame at the drop point with the default breakpoint. While a page is over the board, a dashed
 * outline shows where the frame will land. The listeners sit on the canvas element, so the
 * selection layer above keeps all its own events.
 */
export function FrameDropLayer({ project, boardId, selection, pageOps, readOnly }: Props) {
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const camera = useCameraStore();
  const cam = useCamera(camera);
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  const [over, setOver] = useState<Point | null>(null);
  const editable = !readOnly && can(pageOps.role, "editProject");

  useEffect(() => {
    const root = anchor?.closest<HTMLElement>(".cv");
    if (!root || !editable) return;
    const toBoard = (event: DragEvent): Point => {
      const screen = clientToScreen(
        { x: event.clientX, y: event.clientY },
        root.getBoundingClientRect(),
      );
      return screenToBoard(screen, camera.getSnapshot());
    };
    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer || !hasPageDrag(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setOver(toBoard(event));
    };
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
      setOver(null);
    };
    const onDrop = (event: DragEvent) => {
      setOver(null);
      const payload = event.dataTransfer ? getPageDrag(event.dataTransfer) : null;
      if (!payload || payload.projectId !== pageOps.projectId) return;
      event.preventDefault();
      try {
        const frame = createFrameFromPage(project, boardId, {
          pageId: payload.pageId,
          at: toBoard(event),
        });
        selection.set([frame.id]);
      } catch (error) {
        toast({ message: errorMessage(error), icon: "error" });
      }
    };
    root.addEventListener("dragover", onDragOver);
    root.addEventListener("dragleave", onDragLeave);
    root.addEventListener("drop", onDrop);
    return () => {
      root.removeEventListener("dragover", onDragOver);
      root.removeEventListener("dragleave", onDragLeave);
      root.removeEventListener("drop", onDrop);
    };
  }, [
    anchor,
    editable,
    camera,
    project,
    boardId,
    selection,
    pageOps.projectId,
    toast,
    errorMessage,
  ]);

  const ghost = over ? defaultFrameSize(readBreakpointSettings(project)) : null;
  const origin = over ? boardToScreen(over, cam) : null;
  return (
    <div ref={setAnchor} className="ftl">
      {ghost && origin ? (
        <div
          className="ftl-box ftl-box--ghost"
          aria-hidden="true"
          style={{
            left: origin.x,
            top: origin.y,
            width: ghost.w * cam.zoom,
            height: ghost.h * cam.zoom,
          }}
        />
      ) : null}
    </div>
  );
}
