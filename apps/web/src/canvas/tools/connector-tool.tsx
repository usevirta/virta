import { resolveConnectorEnds, type BoardNode } from "@virta/schema/ops";
import { routeConnector } from "../whiteboard/connector-routing";
import { CONNECTOR_WIDTH } from "../whiteboard/nodes/Connector";
import type { Camera, Point } from "../coords";

/** A connector drag shorter than this (screen pixels) is a click and draws nothing (mock: 10). */
export const CONNECTOR_DRAG_THRESHOLD = 10;

type Props = {
  start: Point;
  end: Point;
  /** The nodes under the press and under the pointer, which the ends will attach to. */
  from: BoardNode | null;
  to: BoardNode | null;
  camera: Camera;
};

const boxOf = (node: BoardNode | null) => (node ? node.box : null);

/**
 * The connector being drawn with the connector tool (X), in screen space: the straight line it
 * will get, ends already on the nodes they attach to, and those nodes outlined.
 */
export function ConnectorPreview({ start, end, from, to, camera }: Props) {
  const ends = resolveConnectorEnds(
    {
      start: from ? { nodeId: from.id, ...start } : start,
      end: to ? { nodeId: to.id, ...end } : end,
      style: "straight",
    },
    (id) => (id === from?.id ? boxOf(from) : id === to?.id ? boxOf(to) : null),
  );
  const route = routeConnector("straight", ends.start, ends.end);
  const outline = (node: BoardNode | null) =>
    node ? (
      <rect
        key={node.id}
        className="wb-conn-sel__target"
        x={node.box.x}
        y={node.box.y}
        width={node.box.w}
        height={node.box.h}
        transform={
          node.box.rotation === 0
            ? undefined
            : `rotate(${node.box.rotation} ${node.box.x + node.box.w / 2} ${node.box.y + node.box.h / 2})`
        }
        style={{ strokeWidth: 2 / camera.zoom }}
      />
    ) : null;
  return (
    <svg className="wb-conn-sel" aria-hidden="true" data-testid="connector-preview">
      <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
        {outline(from)}
        {outline(to)}
        <path
          className="wb-conn-sel__line"
          d={route.d}
          style={{ strokeWidth: Math.max(CONNECTOR_WIDTH, 2 / camera.zoom) }}
        />
      </g>
    </svg>
  );
}
