import {
  connectedCopy,
  createConnector,
  resolveAnchor,
  type BoardNode,
  type Side,
} from "@virta/schema/ops";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useT } from "../../i18n/hooks";
import { Icon } from "../../ui";
import { boardToScreen, type Camera, type Point } from "../coords";
import { ConnectorPreview } from "../tools/connector-tool";
import { attachableAt, bindAt, SIDES } from "./connector-routing";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  node: BoardNode;
  nodes: readonly BoardNode[];
  camera: Camera;
  toBoard: (x: number, y: number) => Point;
  select: (id: NodeId) => void;
};

/** Click for a connected duplicate, drag from the same handle to make a custom connection. */
export function QuickConnect({ project, boardId, node, nodes, camera, toBoard, select }: Props) {
  const t = useT();
  const press = useRef<{ side: Side; pointerId: number; point: Point } | null>(null);
  const [preview, setPreview] = useState<React.ComponentProps<typeof ConnectorPreview> | null>(
    null,
  );
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        press.current = null;
        setPreview(null);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, []);
  const copy = (side: Side) => {
    const result = connectedCopy(project, boardId, node.id, side);
    if (result) select(result.copyId);
  };
  const connection = (event: PointerEvent) => {
    const current = press.current;
    if (!current || current.pointerId !== event.pointerId) return null;
    const p = toBoard(event.clientX, event.clientY);
    if (Math.hypot(p.x - current.point.x, p.y - current.point.y) * camera.zoom < 5) return null;
    const to = attachableAt(nodes, p, node.id, camera.zoom);
    const start = { ...current.point, nodeId: node.id, anchor: current.side };
    return { start, end: bindAt(to, p, start, event.altKey), from: node, to, camera };
  };
  return (
    <>
      {preview && <ConnectorPreview {...preview} />}
      {SIDES.map((side) => {
        const at = boardToScreen(resolveAnchor(node.box, side, 0).point, camera);
        return (
          <button
            type="button"
            className="wb-connect-plus"
            key={side}
            data-side={side}
            style={{ left: at.x, top: at.y }}
            aria-label={t(`whiteboard.connector.copy.${side}`)}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              press.current = {
                side,
                pointerId: event.pointerId,
                point: toBoard(event.clientX, event.clientY),
              };
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch {
                /* Synthetic pointer. */
              }
            }}
            onPointerMove={(event) => {
              event.stopPropagation();
              if (press.current) setPreview(connection(event));
            }}
            onPointerCancel={() => {
              press.current = null;
              setPreview(null);
            }}
            onPointerUp={(event) => {
              event.stopPropagation();
              if (press.current?.pointerId !== event.pointerId) return;
              const link = connection(event);
              press.current = null;
              setPreview(null);
              if (link) select(createConnector(project, boardId, link).id);
              else copy(side);
            }}
            onClick={(event) => {
              if (event.detail === 0) copy(side);
            }}
          >
            <Icon name="plus" size="sm" />
          </button>
        );
      })}
    </>
  );
}
