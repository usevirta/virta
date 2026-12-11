import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ElementOutline, selectedRect } from "../../canvas/frame/ElementOutline";
import { useT } from "../../i18n/hooks";
import { useApply } from "../../panels/right/design/use-apply";
import { cx, Icon } from "../../ui";
import { dropSiblings, dropTarget, movedPosition, renderedFlow, type DropTarget } from "./drag";
import { useSelectedElement, type VisualElement } from "./useSelectedElement";
import type { SelectedElement, VidRectMap } from "../../canvas/frame/FrameHost";
import type { VidRect } from "@virta/runtime/protocol";
import "./drag.css";

type Point = { x: number; y: number };

type Drag = {
  pointerId: number;
  /** Frame body pixels per document pixel: the board zoom. */
  scale: number;
  origin: Point;
  start: Point;
  point: Point;
  target: DropTarget | null;
};

type Props = {
  element: SelectedElement;
  rects: VidRectMap | null;
};

/**
 * The outline of the selected element with a drag handle in its tag, for the lock holder (04 ·
 * Visual editor): dragging it reorders the element among its siblings, showing where it lands,
 * and dropping writes the move (`moveTo`, vids kept). An element with `position: absolute` is
 * positioned freely instead: dropping writes its offsets to `managedCss` (`movedPosition`). Both
 * are one undo step. Escape or a lost pointer cancels. The selection comes from the editor's
 * `SelectedElementProvider`, shared with the Design tab.
 */
export function ElementDrag({ element, rects }: Props) {
  const selection = useSelectedElement();
  const visual =
    selection.status === "element" && selection.element.vid === element.vid
      ? selection.element
      : null;
  return visual ? (
    <Draggable visual={visual} element={element} rects={rects} />
  ) : (
    <ElementOutline element={element} rects={rects} readOnly={false} />
  );
}

function Draggable({ visual, element, rects }: { visual: VisualElement } & Props) {
  const t = useT("common");
  const apply = useApply(visual);
  const [drag, setDragState] = useState<Drag | null>(null);
  // Pointer events can follow each other before a render: handlers read the latest drag here.
  const current = useRef<Drag | null>(null);
  const setDrag = (next: Drag | null) => {
    current.current = next;
    setDragState(next);
  };
  const rect = selectedRect(element, rects);
  const absolute = visual.computed?.styles.position === "absolute";
  const placement = visual.placement;
  const siblings =
    placement && rects && visual.vid !== null
      ? dropSiblings(placement.siblings, visual.vid, rects)
      : [];
  const flow = renderedFlow(visual.computed?.parent ?? null, siblings);
  // Escape cancels a drag in progress, before it reaches the shortcuts (which would leave edit mode).
  const dragging = drag !== null;
  useEffect(() => {
    if (!dragging) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setDrag(null);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [dragging]);
  // Losing the lock (or the element's place) mid-drag drops the gesture: nothing is written.
  const usable = visual.editable && placement !== null;
  const [wasUsable, setWasUsable] = useState(usable);
  if (wasUsable !== usable) {
    setWasUsable(usable);
    if (!usable) setDragState(null);
  }
  useEffect(() => {
    if (!usable) current.current = null;
  }, [usable]);
  const outline = <ElementOutline element={element} rects={rects} readOnly={false} />;
  if (!visual.editable || rect === null || (!absolute && siblings.length === 0)) return outline;

  const toDocument = (
    event: { clientX: number; clientY: number },
    scale: number,
    origin: Point,
  ) => ({
    x: (event.clientX - origin.x) / scale,
    y: (event.clientY - origin.y) / scale,
  });

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const body = event.currentTarget.closest<HTMLElement>(".nd-frame__body");
    if (!body || body.offsetWidth === 0) return;
    const bounds = body.getBoundingClientRect();
    const scale = bounds.width / body.offsetWidth;
    const origin = { x: bounds.left, y: bounds.top };
    const start = toDocument(event, scale, origin);
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ pointerId: event.pointerId, scale, origin, start, point: start, target: null });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = current.current;
    if (drag?.pointerId !== event.pointerId) return;
    const point = toDocument(event, drag.scale, drag.origin);
    const target = absolute ? null : dropTarget(siblings, point, flow);
    setDrag({ ...drag, point, target });
  };

  const end = (event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) => {
    const drag = current.current;
    if (drag?.pointerId !== event.pointerId) return;
    setDrag(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!commit) return;
    const dx = drag.point.x - drag.start.x;
    const dy = drag.point.y - drag.start.y;
    if (absolute) {
      if (Math.round(dx) === 0 && Math.round(dy) === 0) return;
      apply({
        type: "style",
        decls: movedPosition(visual.computed?.styles ?? {}, visual.declarations, dx, dy),
      });
    } else if (placement && drag.target && drag.target.index !== placement.index) {
      apply({ type: "moveTo", parent: placement.parent, index: drag.target.index });
    }
  };

  const target = drag?.target ?? null;
  const moves = target !== null && target.index !== placement?.index;
  const ghost: VidRect | null =
    drag && absolute
      ? {
          x: rect.x + drag.point.x - drag.start.x,
          y: rect.y + drag.point.y - drag.start.y,
          width: rect.width,
          height: rect.height,
        }
      : null;
  const label = absolute ? t("canvas.frameMode.dragPosition") : t("canvas.frameMode.dragReorder");

  return (
    <>
      <ElementOutline element={element} rects={rects} readOnly={false}>
        <button
          type="button"
          className={cx("fm-el__grip", drag && "is-dragging")}
          aria-label={label}
          title={label}
          data-testid="element-drag"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(event) => {
            end(event, true);
          }}
          onPointerCancel={(event) => {
            end(event, false);
          }}
          onLostPointerCapture={() => {
            setDrag(null);
          }}
        >
          <Icon name="drag" size="sm" />
        </button>
      </ElementOutline>
      {moves ? (
        <span
          className={cx("fm-drop", flow.axis === "row" ? "fm-drop--v" : "fm-drop--h")}
          data-testid="element-drop"
          style={{
            left: target.line.x,
            top: target.line.y,
            width: target.line.width || undefined,
            height: target.line.height || undefined,
          }}
        />
      ) : null}
      {ghost ? (
        <span
          className="fm-ghost"
          data-testid="element-ghost"
          style={{ left: ghost.x, top: ghost.y, width: ghost.width, height: ghost.height }}
        />
      ) : null}
    </>
  );
}
