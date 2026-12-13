import {
  resolveAnchor,
  resolveConnectorEnds,
  type BoardNode,
  type ConnectorEnd,
} from "@virta/schema/ops";
import { routeConnector, SIDES } from "../whiteboard/connector-routing";
import { Cap, CONNECTOR_WIDTH } from "../whiteboard/nodes/Connector";
import { polygonPath } from "../whiteboard/shape-path";
import type { Camera } from "../coords";

export const CONNECTOR_DRAG_THRESHOLD = 10;
const PREVIEW_STROKE = "var(--accent)";

type Props = {
  start: ConnectorEnd;
  end: ConnectorEnd;
  from: BoardNode | null;
  to: BoardNode | null;
  camera: Camera;
};

export function ConnectorTarget({
  node,
  zoom,
  anchor,
}: {
  node: BoardNode;
  zoom: number;
  anchor?: ConnectorEnd["anchor"];
}) {
  const { x, y, w, h, rotation, shape, radius } = node.box;
  const active = anchor && resolveAnchor(node.box, anchor, 0).point;
  return (
    <g className="wb-conn-target">
      <g
        className="wb-conn-sel__target"
        transform={`translate(${x} ${y}) rotate(${rotation} ${w / 2} ${h / 2})`}
        strokeWidth={2 / zoom}
      >
        {shape === "triangle" || shape === "diamond" ? (
          <path d={polygonPath(shape, w, h)} />
        ) : shape === "ellipse" ? (
          <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} />
        ) : (
          <rect width={w} height={h} rx={shape === "rect" ? (radius ?? 18) : 0} />
        )}
      </g>
      {typeof anchor !== "object" &&
        SIDES.map((side) => {
          const p = resolveAnchor(node.box, side, 0).point;
          return (
            <circle
              key={side}
              data-anchor={side}
              cx={p.x}
              cy={p.y}
              r={4 / zoom}
              strokeWidth={2 / zoom}
            />
          );
        })}
      {active && (
        <circle
          className="is-active"
          cx={active.x}
          cy={active.y}
          r={6 / zoom}
          strokeWidth={2 / zoom}
        />
      )}
    </g>
  );
}

export function ConnectorPreview({ start, end, from, to, camera }: Props) {
  const ends = resolveConnectorEnds({ start, end, style: "straight" }, (id) =>
    id === from?.id ? from.box : id === to?.id ? to.box : null,
  );
  const route = routeConnector("straight", ends.start, ends.end);
  return (
    <svg className="wb-conn-sel" aria-hidden="true" data-testid="connector-preview">
      <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
        {from && <ConnectorTarget node={from} zoom={camera.zoom} anchor={start.anchor} />}
        {to && <ConnectorTarget node={to} zoom={camera.zoom} anchor={end.anchor} />}
        <path
          className="wb-conn-sel__line"
          d={route.d}
          style={{ strokeWidth: Math.max(CONNECTOR_WIDTH, 2 / camera.zoom) }}
        />
        <Cap cap="arrow" tip={ends.end.point} direction={route.endTip} stroke={PREVIEW_STROKE} />
      </g>
    </svg>
  );
}
