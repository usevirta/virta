import { setConnectorEnd, type BoardNode, type ConnectorEnd } from "@virta/schema/ops";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { boardToScreen, type Camera, type Point } from "../coords";
import { connectorDraft } from "./connector-draft";
import { attachableAt } from "./connector-routing";
import { CONNECTOR_WIDTH, ConnectorLabel, useConnectorDrawing } from "./nodes/Connector";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type * as Y from "yjs";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  id: NodeId;
  connector: Y.Map<unknown>;
  camera: Camera;
  /** The board's nodes in z-order, for the node under a dragged end. */
  nodes: readonly BoardNode[];
  /** A pointer position in board units. */
  toBoard: (clientX: number, clientY: number) => Point;
  /** Viewers and locked connectors show the selection without handles. */
  editable: boolean;
};

type Drag = { which: "start" | "end"; pointerId: number; end: ConnectorEnd };

/**
 * The selected connector (mock: `.bd-wire.is-selected`): its line in the accent color and a handle
 * on each end. Dragging a handle moves that end; over a node it attaches there (the node is
 * outlined), elsewhere it stays free. The end is written when the pointer is released, in one
 * undoable step; Esc or a cancelled pointer leaves the connector as it was.
 */
export function ConnectorHandles({
  project,
  boardId,
  id,
  connector,
  camera,
  nodes,
  toBoard,
  editable,
}: Props) {
  const drawing = useConnectorDrawing(id, connector);
  const drag = useRef<Drag | null>(null);
  const [target, setTarget] = useState<BoardNode | null>(null);

  // A draft left behind (the connector deselected or removed mid drag) never sticks.
  useEffect(
    () => () => {
      if (connectorDraft.get()?.id === id) connectorDraft.set(null);
    },
    [id],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.preventDefault();
      event.stopPropagation();
      drag.current = null;
      setTarget(null);
      connectorDraft.set(null);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, []);

  if (!drawing) return null;

  const onDown = (which: "start" | "end") => (event: ReactPointerEvent<HTMLElement>) => {
    if (!editable || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone (synthetic or cancelled): the drag still works without capture.
    }
    drag.current = { which, pointerId: event.pointerId, end: drawing.view[which] };
  };

  const onMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    const point = toBoard(event.clientX, event.clientY);
    // Never onto the node the other end is on: a connector does not link a node to itself.
    const other = drawing.view[current.which === "start" ? "end" : "start"].nodeId;
    const over = attachableAt(nodes, point, other);
    current.end = over ? { nodeId: over.id, ...point } : point;
    setTarget(over);
    connectorDraft.set({ id, which: current.which, end: current.end });
  };

  const onUp = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    event.stopPropagation();
    drag.current = null;
    setTarget(null);
    if (connectorDraft.get()?.id === id) {
      setConnectorEnd(project, boardId, id, current.which, current.end);
      connectorDraft.set(null);
    }
  };

  const onCancel = () => {
    drag.current = null;
    setTarget(null);
    connectorDraft.set(null);
  };

  const handle = (which: "start" | "end", point: Point) => {
    const at = boardToScreen(point, camera);
    return (
      <i
        key={which}
        className="sel-handle wb-conn-handle"
        data-end={which}
        style={{ left: at.x, top: at.y }}
        onPointerDown={onDown(which)}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
      />
    );
  };

  const outline = target ? target.box : null;
  return (
    <>
      <svg className="wb-conn-sel" aria-hidden="true">
        <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
          <path
            className="wb-conn-sel__line"
            d={drawing.route.d}
            style={{ strokeWidth: Math.max(CONNECTOR_WIDTH, 2 / camera.zoom) }}
          />
          {/* The label stays readable above the highlighted line. */}
          <ConnectorLabel at={drawing.route.label} text={drawing.label} />
          {outline ? (
            <rect
              className="wb-conn-sel__target"
              x={outline.x}
              y={outline.y}
              width={outline.w}
              height={outline.h}
              transform={
                outline.rotation === 0
                  ? undefined
                  : `rotate(${outline.rotation} ${outline.x + outline.w / 2} ${outline.y + outline.h / 2})`
              }
              style={{ strokeWidth: 2 / camera.zoom }}
            />
          ) : null}
        </g>
      </svg>
      {editable ? [handle("start", drawing.start), handle("end", drawing.end)] : null}
    </>
  );
}
