import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { readBreakpointSettings } from "../../doc/breakpoint-ops";
import { type PageOpsContext } from "../../doc/page-ops";
import { useT } from "../../i18n/hooks";
import { nextPageName, readPages } from "../../panels/left/pages-model";
import { cx, Icon, useToast } from "../../ui";
import { useCamera, useCameraStore } from "../camera-hooks";
import { boardToScreen, clientToScreen, screenToBoard, type Point, type Rect } from "../coords";
import { createFrameWithNewPage, type FrameRect } from "../frame/create-frame";
import { frameToolRect } from "./frame-tool";
import type { ToolStore } from "./tool-store";
import type { SelectionStore } from "../selection/selection-store";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";
import "../frame/frame-layers.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  selection: SelectionStore;
  tools: ToolStore;
  pageOps: PageOpsContext;
  /** The frame tool is the active tool. */
  active: boolean;
};

type Drag = { id: number; start: Point; end: Point; square: boolean };

/**
 * The frame tool (03 · Frame): drag on the board to draw a frame; it creates a new empty page and
 * a frame of that size. The API creates the page sources first, so a dashed placeholder stays
 * where the frame will be until the frame is committed (or the creation fails).
 */
export function FrameToolLayer({ project, boardId, selection, tools, pageOps, active }: Props) {
  const t = useT("common");
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const camera = useCameraStore();
  const cam = useCamera(camera);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [pending, setPending] = useState<FrameRect | null>(null);

  // Leaving the tool (Esc, another tool) abandons a gesture in progress.
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) {
    setWasActive(active);
    if (!active) setDrag(null);
  }

  const toBoard = (event: { clientX: number; clientY: number }): Point => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    const screen = clientToScreen(
      { x: event.clientX, y: event.clientY },
      rect ?? { left: 0, top: 0 },
    );
    return screenToBoard(screen, camera.getSnapshot());
  };

  const rectOf = (gesture: Drag): FrameRect =>
    frameToolRect({
      start: gesture.start,
      end: gesture.end,
      zoom: camera.getSnapshot().zoom,
      settings: readBreakpointSettings(project),
      square: gesture.square,
    });

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!active || event.button !== 0 || drag || pending) return;
    const point = toBoard(event);
    setDrag({ id: event.pointerId, start: point, end: point, square: event.shiftKey });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone (synthetic or cancelled): the gesture still works without capture.
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag?.id !== event.pointerId) return;
    setDrag({ ...drag, end: toBoard(event), square: event.shiftKey });
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag?.id !== event.pointerId) return;
    const rect = rectOf({ ...drag, end: toBoard(event), square: event.shiftKey });
    setDrag(null);
    setPending(rect);
    tools.reset();
    createFrameWithNewPage(pageOps, boardId, {
      rect,
      pageName: nextPageName(readPages(project)),
    })
      .then(({ frame }) => {
        selection.set([frame.id]);
      })
      .catch((error: unknown) => {
        toast({ message: errorMessage(error), icon: "error" });
      })
      .finally(() => {
        setPending(null);
      });
  };

  const screenRect = (rect: Rect) => {
    const origin = boardToScreen(rect, cam);
    return { left: origin.x, top: origin.y, width: rect.w * cam.zoom, height: rect.h * cam.zoom };
  };
  const preview = drag ? rectOf(drag) : null;
  const previewBox = preview ? screenRect(preview) : null;

  return (
    <div
      ref={surfaceRef}
      className={cx("ftl", active && "ftl--active")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        setDrag(null);
      }}
    >
      {preview && previewBox ? (
        <>
          <div className="ftl-box" aria-hidden="true" style={previewBox} />
          <div
            className="ftl-size"
            style={{
              left: previewBox.left + previewBox.width / 2,
              top: previewBox.top + previewBox.height + 8,
            }}
          >
            {`${Math.round(preview.w)} × ${Math.round(preview.h)}`}
          </div>
        </>
      ) : null}
      {pending ? (
        <div className="ftl-box ftl-box--pending" role="status" style={screenRect(pending)}>
          <span className="ftl-pending">
            <Icon name="replay" size="sm" />
            {t("canvas.frameTool.creating")}
          </span>
        </div>
      ) : null}
    </div>
  );
}
