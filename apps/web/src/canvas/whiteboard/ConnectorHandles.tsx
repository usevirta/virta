import {
  nearestOnRoute,
  setConnectorEnd,
  setWhiteboardFields,
  type BoardNode,
} from "@virta/schema/ops";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "../../i18n/hooks";
import { boardToScreen, type Camera, type Point } from "../coords";
import { ConnectorTarget } from "../tools/connector-tool";
import { connectorDraft, type ConnectorDraft } from "./connector-draft";
import { attachableAt, bindAt } from "./connector-routing";
import {
  CONNECTOR_WIDTH,
  ConnectorLabel,
  displayLabel,
  useConnectorDrawing,
} from "./nodes/Connector";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type * as Y from "yjs";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  id: NodeId;
  connector: Y.Map<unknown>;
  camera: Camera;
  nodes: readonly BoardNode[];
  toBoard: (clientX: number, clientY: number) => Point;
  editable: boolean;
  hover?: boolean;
  editLabel?: ((id: NodeId) => boolean) | undefined;
};

type Part = "start" | "end" | "middle" | "label";
type Drag = {
  which: Part;
  pointerId: number;
  origin: Point;
  handle: Point;
  axis?: "x" | "y" | undefined;
};
type Pointer = ReactPointerEvent<Element>;

export function ConnectorHandles({
  project,
  boardId,
  id,
  connector,
  camera,
  nodes,
  toBoard,
  editable,
  hover,
  editLabel,
}: Props) {
  const drawing = useConnectorDrawing(id, connector);
  const t = useT();

  const drag = useRef<Drag | null>(null);
  const [target, setTarget] = useState<BoardNode | null>(null);

  useEffect(() => {
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !drag.current) return;
      event.stopPropagation();
      drag.current = null;
      setTarget(null);
      connectorDraft.set(null);
    };
    window.addEventListener("keydown", cancel, true);
    return () => {
      window.removeEventListener("keydown", cancel, true);
      if (connectorDraft.get()?.id === id) connectorDraft.set(null);
    };
  }, [id]);

  if (!drawing) return null;
  const { start, end, route, view } = drawing;
  const label = displayLabel(drawing, t);
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const reset = () => {
    drag.current = null;
    setTarget(null);
    connectorDraft.set(null);
  };
  const draftAt = (current: Drag, event: Pointer): ConnectorDraft => {
    const point = toBoard(event.clientX, event.clientY);
    const { which, axis, origin, handle } = current;
    if (which === "start" || which === "end") {
      const other = which === "start" ? "end" : "start";
      const over = attachableAt(nodes, point, view[other].nodeId, camera.zoom);
      setTarget(over);
      return { id, which, end: bindAt(over, point, drawing[other], event.altKey) };
    }
    const p = { x: handle.x + point.x - origin.x, y: handle.y + point.y - origin.y };
    if (which === "label")
      return { id, which: "route", patch: { labelPosition: nearestOnRoute(route, p).fraction } };
    const delta = { x: p.x - mid.x, y: p.y - mid.y };
    return {
      id,
      which: "route",
      patch: axis ? { elbow: { axis, offset: delta[axis] } } : { bend: delta },
    };
  };
  const onDown = (event: Pointer, which: Part, point: Point) => {
    if (!editable || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    if (event.currentTarget.hasPointerCapture(event.pointerId) === false) {
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Synthetic pointer. */
      }
    }
    drag.current = {
      which,
      pointerId: event.pointerId,
      origin: toBoard(event.clientX, event.clientY),
      handle: point,
      axis: route.axis,
    };
  };
  const events = {
    onPointerMove: (event: Pointer) => {
      event.stopPropagation();
      const current = drag.current;
      if (current?.pointerId === event.pointerId) connectorDraft.set(draftAt(current, event));
    },
    onPointerUp: (event: Pointer) => {
      event.stopPropagation();
      const current = drag.current;
      if (current?.pointerId !== event.pointerId) return;
      if (editable && connectorDraft.get()?.id === id) {
        const draft = draftAt(current, event);
        if (draft.which === "route") setWhiteboardFields(project, boardId, id, draft.patch);
        else setConnectorEnd(project, boardId, id, draft.which, draft.end);
      }
      reset();
    },
    onPointerCancel: reset,
    onDoubleClick: (event: React.MouseEvent) => {
      if (editable) {
        event.stopPropagation();
        editLabel?.(id);
      }
    },
  };
  const handles: Array<["start" | "end" | "middle", Point]> = [];
  if (editable || hover) handles.push(["start", start], ["end", end]);
  if (editable && route.handle) handles.push(["middle", route.handle]);
  const draft = connectorDraft.get();
  return (
    <>
      <svg className="wb-conn-sel" data-hover={hover} aria-hidden="true">
        <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
          <path
            className="wb-conn-sel__line"
            d={route.d}
            strokeDasharray={view.dashed ? (drawing.proposal ? "22 14" : "14 10") : undefined}
            style={{ strokeWidth: Math.max(CONNECTOR_WIDTH, 2 / camera.zoom) }}
          />
          <g
            className={editable ? "wb-conn-label-drag" : undefined}
            {...events}
            onPointerDown={(event) => onDown(event, "label", route.label)}
          >
            <ConnectorLabel at={route.label} text={label} />
          </g>
          {target && (
            <ConnectorTarget
              node={target}
              zoom={camera.zoom}
              anchor={draft && draft.which !== "route" ? draft.end.anchor : undefined}
            />
          )}
        </g>
      </svg>
      {handles.map(([which, point]) => {
        const at = boardToScreen(point, camera);
        // Keep the bend control reachable when a label covers the middle.
        const lift =
          which === "middle" &&
          label &&
          Math.abs(point.x - route.label.x) < 280 &&
          Math.abs(point.y - route.label.y) < 24
            ? 24 * camera.zoom + 9
            : 0;
        return (
          <i
            key={which}
            className="sel-handle wb-conn-handle"
            data-end={which}
            data-bound={which !== "middle" && drawing.bound[which]}
            data-axis={which === "middle" ? route.axis : undefined}
            style={{ left: at.x, top: at.y - lift, pointerEvents: hover ? "none" : undefined }}
            {...events}
            onPointerDown={(event) => onDown(event, which, point)}
          />
        );
      })}
    </>
  );
}
