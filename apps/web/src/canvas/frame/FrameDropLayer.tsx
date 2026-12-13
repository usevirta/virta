import {
  WireframeBlock,
  LibraryId,
  can,
  type BoardId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  resolveBlockComponent,
  createComponentBlock,
  readBreakpointSettings,
  createFrameFromPage,
  defaultFrameSize,
} from "@virta/schema/ops";
import { type PageOpsContext } from "@virta/schema/ops";
import { useEffect, useState } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { getPageDrag, hasPageDrag } from "../../doc/page-drag";
import {
  COMPONENT_DRAG_TYPE,
  getComponentDrag,
  endComponentDrag,
} from "../../editor/visual/component-drag";
import { instanceAttributes } from "../../editor/visual/insert-instance";
import { useToast } from "../../ui";
import { useCamera, useCameraStore } from "../camera-hooks";
import { boardToScreen, clientToScreen, screenToBoard, type Point } from "../coords";
import { BLOCK_DRAG_TYPE, placeBlock, shapeToolRect } from "../tools/shape-tool";
import { linkedLibrariesStore } from "./linked-libraries";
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
      if (
        !event.defaultPrevented &&
        event.dataTransfer?.types.some(
          (type) => type === COMPONENT_DRAG_TYPE || type === BLOCK_DRAG_TYPE,
        )
      ) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        return;
      }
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
      if (
        event.defaultPrevented ||
        (event.target instanceof Element && event.target.closest(".fm-drop-layer"))
      )
        return;
      if (event.dataTransfer?.types.includes(BLOCK_DRAG_TYPE)) {
        const block = WireframeBlock.safeParse(event.dataTransfer.getData(BLOCK_DRAG_TYPE)).data;
        if (!block) return;
        event.preventDefault();
        const point = toBoard(event);
        const rect = shapeToolRect({ start: point, end: point, zoom: camera.getSnapshot().zoom });
        selection.set([placeBlock(project, boardId, block, rect).id]);
        return;
      }
      const drag = event.dataTransfer && getComponentDrag(event.dataTransfer);
      if (drag && drag.projectId === pageOps.projectId) {
        endComponentDrag();
        const libraryId = LibraryId.safeParse(drag.libraryId ?? drag.projectId).data;
        if (!libraryId) return;
        const ref = { libraryId, componentId: drag.componentId };
        const resolved = resolveBlockComponent(
          project,
          pageOps.projectId,
          linkedLibrariesStore(project).getSnapshot().components,
          ref,
        );
        if (resolved.missing) return;
        const id = createComponentBlock(
          project,
          boardId,
          toBoard(event),
          {
            ...ref,
            attrs: Object.fromEntries(instanceAttributes(resolved.component)),
          },
          resolved.component,
        );
        if (id) {
          event.preventDefault();
          selection.set([id]);
        }
        return;
      }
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
