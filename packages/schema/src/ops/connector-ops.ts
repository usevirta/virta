import * as Y from "yjs";
import {
  addNode,
  ConnectorNode,
  newId,
  transact,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
} from "../index";
import {
  attachableBox,
  DEFAULT_CONNECTOR_STROKE,
  readConnectorView,
  resolveConnectorEnds,
  type ConnectorCap,
  type ConnectorEnd,
  type ConnectorStyle,
  type ResolvedEnd,
} from "./connector-geometry";

/*
 * Connector operations (03 · Node types). The ends are plain values replaced whole (last writer
 * wins per end), so moving a node and attaching an end to it at the same time both survive: the
 * end follows the node because it is drawn from the node's box, never from a copy of it.
 */

const round = (value: number) => Math.round(value * 100) / 100;

function nodesMap(project: ProjectDocAccessor, boardId: BoardId): Y.Map<unknown> | null {
  return project.boards.at(boardId)?.record("nodes")?.y ?? null;
}

/**
 * `end` with its `nodeId` kept only when that node exists, can hold an end and is not the node the
 * other end is attached to (`other`): a connector never links a node to itself.
 */
function cleanEnd(nodes: Y.Map<unknown>, end: ConnectorEnd, other?: string): ConnectorEnd {
  const point = { x: round(end.x), y: round(end.y) };
  const nodeId = end.nodeId;
  if (nodeId === undefined || nodeId === other || !attachableBox(nodes, nodeId)) return point;
  return { nodeId, ...point, ...(end.anchor && { anchor: end.anchor }) };
}

/** The box a connector stores: around its two ends as drawn (selection reads it from the ends). */
function boxAround(start: ResolvedEnd, end: ResolvedEnd) {
  const x = Math.min(start.point.x, end.point.x);
  const y = Math.min(start.point.y, end.point.y);
  return {
    x: round(x),
    y: round(y),
    w: round(Math.max(start.point.x, end.point.x) - x),
    h: round(Math.max(start.point.y, end.point.y) - y),
  };
}

export type ConnectorInput = {
  start: ConnectorEnd;
  end: ConnectorEnd;
  style?: ConnectorStyle;
  startCap?: ConnectorCap;
  endCap?: ConnectorCap;
  stroke?: string;
  dashed?: boolean;
  label?: string;
  bend?: ConnectorNode["bend"];
  elbow?: ConnectorNode["elbow"];
  labelPosition?: number | undefined;
  proposalId?: string;
};

/** Resolve both ends before committing a connector creation or a multi-end edit. */
export function connectorGeometry(nodes: Y.Map<unknown>, input: ConnectorInput) {
  const style = input.style ?? "straight";
  const start = cleanEnd(nodes, input.start);
  const draft = { start, end: cleanEnd(nodes, input.end, start.nodeId), style };
  const drawn = resolveConnectorEnds(draft, (nodeId) => attachableBox(nodes, nodeId));
  const at = (end: ConnectorEnd, resolved: ResolvedEnd): ConnectorEnd => ({
    ...end,
    x: round(resolved.point.x),
    y: round(resolved.point.y),
  });
  return {
    ...boxAround(drawn.start, drawn.end),
    start: at(draft.start, drawn.start) as ConnectorNode["start"],
    end: at(draft.end, drawn.end) as ConnectorNode["end"],
  };
}

/**
 * Adds a connector on top of the board in one user transaction. Ends naming a node that cannot
 * hold one are stored free. Attached ends store where they are drawn now (their position if the
 * node goes). The label starts as an empty shared text, so editing it never has to create one
 * (two peers doing so at once would lose one's typing).
 */
export function createConnector(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: ConnectorInput,
): ConnectorNode {
  const nodes = nodesMap(project, boardId);
  if (!nodes) throw new Error(`Board ${boardId} not found`);
  const style = input.style ?? "straight";
  const id = newId<"NodeId">();
  return ConnectorNode.parse(
    addNode(
      project,
      boardId,
      {
        id,
        type: "connector",
        ...connectorGeometry(nodes, input),
        rotation: 0,
        locked: false,
        style,
        startCap: input.startCap ?? "none",
        endCap: input.endCap ?? "arrow",
        label: input.label ?? "",
        ...(input.bend && { bend: input.bend }),
        ...(input.elbow && { elbow: input.elbow }),
        ...(input.labelPosition !== undefined && { labelPosition: input.labelPosition }),
        stroke: input.stroke ?? DEFAULT_CONNECTOR_STROKE,
        dashed: input.dashed ?? false,
        ...(input.proposalId && { proposalId: input.proposalId }),
      },
      "user",
    ),
  );
}

/**
 * Moves one end of a connector (drag of its handle): attached when `end.nodeId` names a node that
 * can hold it, free otherwise. One user transaction; false when the connector is missing or locked.
 */
export function setConnectorEnd(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  which: "start" | "end",
  end: ConnectorEnd,
): boolean {
  const nodes = nodesMap(project, boardId);
  const connector: unknown = nodes?.get(id);
  if (!nodes || !(connector instanceof Y.Map) || connector.get("locked") === true) return false;
  const view = readConnectorView(connector as Y.Map<unknown>);
  if (!view) return false;
  const other = view[which === "start" ? "end" : "start"].nodeId;
  const next = { ...view, [which]: cleanEnd(nodes, end, other) };
  const drawn = resolveConnectorEnds(next, (nodeId) => attachableBox(nodes, nodeId));
  const stored = { ...next[which], x: round(drawn[which].point.x), y: round(drawn[which].point.y) };
  transact(project.doc, "user", () => {
    connector.set(which, stored);
    for (const [key, value] of Object.entries(boxAround(drawn.start, drawn.end))) {
      if (connector.get(key) !== value) connector.set(key, value);
    }
  });
  return true;
}

const ENDS = ["start", "end"] as const;

/**
 * Part of a node deletion (call it inside the deleting transaction, before the nodes go): every
 * connector that stays and has an end attached to a removed node gets that end back as a free
 * end where it is drawn now.
 */
export function detachConnectorEnds(nodes: Y.Map<unknown>, removed: ReadonlySet<string>): void {
  for (const [id, connector] of nodes.entries()) {
    if (removed.has(id) || !(connector instanceof Y.Map)) continue;
    const map = connector as Y.Map<unknown>;
    const view = readConnectorView(map);
    if (!view) continue;
    const hit = ENDS.filter((which) => {
      const nodeId = view[which].nodeId;
      return nodeId !== undefined && removed.has(nodeId);
    });
    if (hit.length === 0) continue;
    const drawn = resolveConnectorEnds(view, (nodeId) => attachableBox(nodes, nodeId));
    for (const which of hit) {
      map.set(which, { x: round(drawn[which].point.x), y: round(drawn[which].point.y) });
    }
  }
}

/**
 * Part of a move (inside the moving transaction): the free ends of a connector follow the move;
 * ends attached to a live node stay with that node. An end naming a node that is gone counts as
 * free and loses the stale id.
 */
export function shiftFreeEnds(
  nodes: Y.Map<unknown>,
  connector: Y.Map<unknown>,
  dx: number,
  dy: number,
): void {
  const view = readConnectorView(connector);
  if (!view) return;
  for (const which of ENDS) {
    const end = view[which];
    if (end.nodeId !== undefined && attachableBox(nodes, end.nodeId)) continue;
    connector.set(which, { x: round(end.x + dx), y: round(end.y + dy) });
  }
}
