import {
  connectorCapPath,
  connectorCaption,
  attachableBox,
  readConnectorView,
  resolveConnectorEnds,
  type ConnectorCap,
  type ConnectorEnd,
  type ConnectorView,
  type HitBox,
} from "@virta/schema/ops";
import { useMemo, useSyncExternalStore } from "react";
import * as Y from "yjs";
import { useT } from "../../../i18n/hooks";
import { gesturePreview, type GesturePreview } from "../../nodes/node-preview";
import { connectorDraft, type ConnectorDraft } from "../connector-draft";
import { routeConnector, type Route } from "../connector-routing";
import { watchConnector } from "../connector-watch";
import { useNodeTextEdit } from "../text-edit";
import type { Point } from "../../coords";
import type { NodeRendererProps } from "../../nodes/registry";

/** Line width of connectors, in board units (mock `.bd-wire__line`). */
export const CONNECTOR_WIDTH = 4;
const DASH = "14 10";

export type ConnectorDrawing = {
  view: ConnectorView;
  route: Route;
  start: Point;
  end: Point;
  bound: { start: boolean; end: boolean };
  label: string;
  proposal?: { label: string; status: string } | undefined;
  trigger?: string | undefined;
};

/**
 * How a connector is drawn now: its ends resolved on the boxes of the nodes they are attached to,
 * as the running gesture shows them (`preview`), with an end being dragged (`draft`) and, when the
 * connector itself is being moved, its free ends shifted with it.
 */
export function drawConnector(
  id: string,
  connector: Y.Map<unknown>,
  nodes: Y.Map<unknown>,
  preview: GesturePreview | null = null,
  draft: ConnectorDraft | null = null,
): ConnectorDrawing | null {
  const stored = readConnectorView(connector);
  if (!stored) return null;
  const boxOf = (nodeId: string): HitBox | null => {
    const live = attachableBox(nodes, nodeId);
    return live ? { ...live, ...preview?.to.get(nodeId) } : null;
  };
  const from = preview?.from.get(id);
  const to = preview?.to.get(id);
  const shift = (end: ConnectorEnd): ConnectorEnd =>
    from && to && (end.nodeId === undefined || !boxOf(end.nodeId))
      ? { x: end.x + to.x - from.x, y: end.y + to.y - from.y }
      : end;
  const view = { ...stored, start: shift(stored.start), end: shift(stored.end) };
  if (draft?.id === id) {
    if (draft.which === "route") Object.assign(view, draft.patch);
    else view[draft.which] = draft.end;
  }
  const ends = resolveConnectorEnds(view, boxOf);
  return {
    view,
    bound: { start: !!ends.start.box, end: !!ends.end.box },
    route: routeConnector(view.style, ends.start, ends.end, view),
    start: ends.start.point,
    end: ends.end.point,
    ...connectorCaption(connector),
    label: labelOf(connector),
  };
}

/** The label of a connector as a string, whether it is stored shared or plain. */
export function labelOf(connector: Y.Map<unknown>): string {
  const label: unknown = connector.get("label");
  if (label instanceof Y.Text) return label.toJSON();
  return typeof label === "string" ? label : "";
}

const sameDrawing = (a: ConnectorDrawing | null, b: ConnectorDrawing | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.route.d === b.route.d &&
    a.bound.start === b.bound.start &&
    a.bound.end === b.bound.end &&
    a.view.start.nodeId === b.view.start.nodeId &&
    a.view.end.nodeId === b.view.end.nodeId &&
    a.view.labelPosition === b.view.labelPosition &&
    a.trigger === b.trigger &&
    a.proposal?.label === b.proposal?.label &&
    a.proposal?.status === b.proposal?.status &&
    a.label === b.label &&
    a.view.style === b.view.style &&
    a.view.startCap === b.view.startCap &&
    a.view.endCap === b.view.endCap &&
    a.view.stroke === b.view.stroke &&
    a.view.dashed === b.view.dashed);

type DrawingStore = {
  subscribe: (onChange: () => void) => () => void;
  read: () => ConnectorDrawing | null;
};

/**
 * Watches what a connector's drawing depends on (connector-watch) and redraws only when woken:
 * reads in between return the last drawing. `draw` is the drawing function (tests count calls).
 */
export function createDrawingStore(
  id: string,
  connector: Y.Map<unknown>,
  nodes: Y.Map<unknown> | null,
  draw: typeof drawConnector = drawConnector,
): DrawingStore {
  let last: ConnectorDrawing | null = null;
  let stale = true;
  const subscribe = (onChange: () => void) => {
    if (!nodes) return () => undefined;
    // Anything may have changed while nobody was watching.
    stale = true;
    return watchConnector(nodes, id, () => {
      stale = true;
      onChange();
    });
  };
  const read = () => {
    if (!stale) return last;
    stale = false;
    const next = nodes
      ? draw(id, connector, nodes, gesturePreview.get(), connectorDraft.get())
      : null;
    if (!sameDrawing(last, next)) last = next;
    return last;
  };
  return { subscribe, read };
}

/**
 * The drawing of a connector, kept up to date with its own map, the nodes its ends are attached
 * to (moved, resized, deleted, by anyone), the selection gesture and a handle being dragged.
 */
export function useConnectorDrawing(
  id: string,
  connector: Y.Map<unknown>,
): ConnectorDrawing | null {
  const nodes = connector.parent instanceof Y.Map ? (connector.parent as Y.Map<unknown>) : null;
  const store = useMemo(() => createDrawingStore(id, connector, nodes), [id, connector, nodes]);
  return useSyncExternalStore(store.subscribe, store.read, store.read);
}

export function displayLabel(
  { proposal, trigger, label }: ConnectorDrawing,
  t: ReturnType<typeof useT>,
) {
  return [
    proposal
      ? t("wireframe.proposalLabel", { label: proposal.label })
      : trigger && t(`prototype.trigger.${trigger}`),
    proposal?.status === "adopted" && t("wireframe.status.adopted"),
    label,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The label of a connector: a pill centered on `at` (board units), nothing when empty. */
export function ConnectorLabel({ at, text }: { at: Point; text: string }) {
  if (!text) return null;
  return (
    <foreignObject x={at.x - 600} y={at.y - 60} width={1200} height={120}>
      <div className="wb-connector__label">
        <span>{text}</span>
      </div>
    </foreignObject>
  );
}

/** An arrowhead or dot at `tip`, the line arriving along `direction`. */
export function Cap({
  cap,
  tip,
  direction,
  stroke,
}: {
  cap: ConnectorCap;
  tip: Point;
  direction: Point;
  stroke: string;
}) {
  if (cap === "none") return null;
  const solid = cap === "dot" || cap === "triangle";
  return (
    <path
      className={cap === "dot" ? "wb-connector__dot" : "wb-connector__cap"}
      d={connectorCapPath(cap, tip, direction)}
      style={solid ? { fill: stroke } : { stroke }}
    />
  );
}

/**
 * Connector (03 · Node types): a straight, elbow or curved line between two ends, each free or
 * attached to a node, with optional caps and a label (mock `.bd-wire`). It is drawn in board
 * coordinates and is inert in prototype mode (drawing only).
 */
export function Connector({ id, node }: NodeRendererProps) {
  const t = useT();
  const drawing = useConnectorDrawing(id, node);
  const editing = useNodeTextEdit(id);
  if (!drawing) return null;
  const { view, route, trigger, proposal } = drawing;
  const adopted = proposal?.status === "adopted";
  const stroke = adopted ? "var(--success)" : trigger || proposal ? "var(--accent)" : view.stroke;
  return (
    <g
      className="wb-connector"
      data-proposal={proposal?.status}
      data-link={trigger}
      data-style={view.style}
    >
      <path
        className="wb-connector__line"
        d={route.d}
        style={{ stroke }}
        strokeDasharray={view.dashed ? (proposal ? "22 14" : DASH) : undefined}
      />
      <Cap cap={view.startCap} tip={drawing.start} direction={route.startTip} stroke={stroke} />
      <Cap cap={view.endCap} tip={drawing.end} direction={route.endTip} stroke={stroke} />
      <ConnectorLabel at={route.label} text={editing ? "" : displayLabel(drawing, t)} />
    </g>
  );
}
