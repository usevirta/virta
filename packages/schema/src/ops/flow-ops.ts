import {
  Flow,
  newId,
  StartingPoint,
  transact,
  type BoardId,
  type DocOrigin,
  type FlowId,
  type NodeId,
  type ProjectDocAccessor,
  type StartId,
} from "../index";
import { MAX_NAME_LENGTH } from "./board-ops";
import { nodesDeletedBy } from "./node-ops";
import type { OrphanedRef, OrphanRefProvider } from "../vid/orphans";

/*
 * Flows and starting points of a board (06 · Flows, 02 · Board). Both live in Y.Maps keyed by id
 * whose entries are Y.Maps, so peers editing different fields of the same entry merge (last
 * writer wins per field). Operations default to one transaction with the `user` origin (one undo
 * step). Entries come from peers: they are validated on read and invalid ones are skipped, never
 * repaired or removed here.
 *
 * Starting points are ordered by a fractional `order`: a moved entry takes the midpoint of its new
 * neighbours and writes only its own field, so concurrent moves of different entries never
 * overwrite each other. When the gap is too small the list is renumbered in the same transaction.
 * Entries without an order (older documents) sort first; equal orders sort by id.
 */

/** Below this gap a midpoint is no longer reliably between its neighbours. */
const MIN_ORDER_GAP = 1e-6;

export type FlowInput = Omit<Flow, "id">;

/** What a new flow gets when the caller does not say otherwise (mock: click, navigate, smart). */
export const FLOW_DEFAULTS = {
  trigger: "click",
  presentation: "navigate",
  animation: "smart",
  durationMs: 300,
  easing: "ease-out",
} as const satisfies Partial<FlowInput>;

function flowsOf(project: ProjectDocAccessor, boardId: BoardId) {
  return project.boards.at(boardId)?.record("flows");
}

function startsOf(project: ProjectDocAccessor, boardId: BoardId) {
  return project.boards.at(boardId)?.record("startingPoints");
}

function isFrame(project: ProjectDocAccessor, boardId: BoardId, id: string): boolean {
  return (
    project.boards
      .at(boardId)
      ?.record("nodes")
      ?.at(id as NodeId)
      ?.get("type") === "frame"
  );
}

/** A flow as stored, validated; null when it is missing, invalid or stored under another id. */
export function readFlow(project: ProjectDocAccessor, boardId: BoardId, id: FlowId): Flow | null {
  const parsed = Flow.safeParse(flowsOf(project, boardId)?.get(id));
  return parsed.success && parsed.data.id === id ? parsed.data : null;
}

/** The valid flows of a board, by id. */
export function readFlows(project: ProjectDocAccessor, boardId: BoardId): Flow[] {
  const ids = flowsOf(project, boardId)?.ids() ?? [];
  return ids.sort().flatMap((id) => readFlow(project, boardId, id) ?? []);
}

/**
 * Adds a flow from an element of a frame (`from`) to `to`, with `FLOW_DEFAULTS` for what `input`
 * leaves out. Returns its id, or null when the board or the source frame is missing or the flow is
 * invalid.
 */
export function createFlow(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: Pick<FlowInput, "from" | "to"> & Partial<FlowInput>,
  origin: DocOrigin = "user",
): FlowId | null {
  const flows = flowsOf(project, boardId);
  if (!flows || !isFrame(project, boardId, input.from.frameId)) return null;
  const parsed = Flow.safeParse({ ...FLOW_DEFAULTS, ...input, id: newId<"FlowId">() });
  if (!parsed.success) return null;
  flows.set(parsed.data.id, parsed.data, origin);
  return parsed.data.id;
}

/**
 * Changes fields of a flow. Only the fields in `patch` are written, so a concurrent edit of another
 * field survives; `undefined` removes an optional field. False when the flow is missing or the
 * result would be invalid.
 */
export function updateFlow(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: FlowId,
  patch: Partial<FlowInput>,
  origin: DocOrigin = "user",
): boolean {
  const current = readFlow(project, boardId, id);
  const entry = flowsOf(project, boardId)?.at(id);
  if (!current || !entry) return false;
  const next = Flow.safeParse({ ...current, ...patch, id });
  if (!next.success) return false;
  const changed: Partial<Flow> = {};
  for (const key of Object.keys(patch) as (keyof FlowInput)[]) {
    if (JSON.stringify(next.data[key]) !== JSON.stringify(current[key])) {
      Object.assign(changed, { [key]: next.data[key] });
    }
  }
  if (Object.keys(changed).length === 0) return false;
  transact(project.doc, origin, () => {
    entry.update(changed, origin);
  });
  return true;
}

/** Removes a flow; false when it is not there. */
export function deleteFlow(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: FlowId,
  origin: DocOrigin = "user",
): boolean {
  const flows = flowsOf(project, boardId);
  if (!flows?.has(id)) return false;
  flows.delete(id, origin);
  return true;
}

/** Starting points of a board in list order; invalid entries are skipped. */
export function readStartingPoints(project: ProjectDocAccessor, boardId: BoardId): StartingPoint[] {
  const starts = startsOf(project, boardId);
  const list: StartingPoint[] = [];
  for (const id of starts?.ids() ?? []) {
    const parsed = StartingPoint.safeParse(starts?.get(id));
    if (parsed.success && parsed.data.id === id) list.push(parsed.data);
  }
  return list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}

function cleanName(name: string): string | null {
  const trimmed = name.trim().slice(0, MAX_NAME_LENGTH);
  return trimmed === "" ? null : trimmed;
}

/** A name no starting point of the board uses: "Flow 1", "Flow 2", ... (user content, not localized). */
export function nextStartingPointName(project: ProjectDocAccessor, boardId: BoardId): string {
  const taken = new Set(readStartingPoints(project, boardId).map((start) => start.name));
  for (let n = taken.size + 1; ; n++) {
    if (!taken.has(`Flow ${n}`)) return `Flow ${n}`;
  }
}

/**
 * Adds a starting point on a frame, after the last one. A blank name falls back to the next free
 * "Flow N". Returns its id, or null when the frame is missing.
 */
export function createStartingPoint(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: { frameId: NodeId; name?: string; description?: string },
): StartId | null {
  const starts = startsOf(project, boardId);
  if (!starts || !isFrame(project, boardId, input.frameId)) return null;
  const last = readStartingPoints(project, boardId).at(-1);
  const description = input.description?.trim();
  const start = StartingPoint.parse({
    id: newId<"StartId">(),
    name: cleanName(input.name ?? "") ?? nextStartingPointName(project, boardId),
    frameId: input.frameId,
    order: last === undefined ? 0 : Math.floor(last.order ?? 0) + 1,
    ...(description ? { description } : {}),
  });
  starts.set(start.id, start, "user");
  return start.id;
}

/** Renames a starting point; false when it is missing or the name is blank or unchanged. */
export function renameStartingPoint(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: StartId,
  name: string,
): boolean {
  const entry = startsOf(project, boardId)?.at(id);
  const next = cleanName(name);
  if (!entry || next === null || entry.get("name") === next) return false;
  entry.set("name", next, "user");
  return true;
}

/** Sets the description of a starting point; a blank one removes it. */
export function setStartingPointDescription(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: StartId,
  description: string,
): boolean {
  const entry = startsOf(project, boardId)?.at(id);
  if (!entry) return false;
  const next = description.trim() === "" ? undefined : description;
  if (entry.get("description") === next) return false;
  entry.set("description", next, "user");
  return true;
}

/**
 * Moves a starting point to a position of the list (0 = first). False when it is missing or
 * already there.
 */
export function reorderStartingPoint(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: StartId,
  toIndex: number,
): boolean {
  const list = readStartingPoints(project, boardId);
  const from = list.findIndex((start) => start.id === id);
  const entry = startsOf(project, boardId)?.at(id);
  if (from === -1 || !entry) return false;
  const others = list.filter((start) => start.id !== id);
  const to = Math.min(Math.max(Math.trunc(toIndex), 0), others.length);
  if (to === from) return false;
  const orderAt = (index: number) => {
    const start = others[index];
    return start === undefined ? undefined : (start.order ?? 0);
  };
  const before = orderAt(to - 1);
  const after = orderAt(to);
  const order =
    before !== undefined && after !== undefined
      ? (before + after) / 2
      : before !== undefined
        ? Math.floor(before) + 1
        : after !== undefined
          ? Math.ceil(after) - 1
          : 0;
  const roomy =
    (before === undefined || order - before >= MIN_ORDER_GAP) &&
    (after === undefined || after - order >= MIN_ORDER_GAP);
  transact(project.doc, "user", () => {
    if (roomy) {
      entry.set("order", order, "user");
      return;
    }
    const moved = list[from];
    const sequence = [...others.slice(0, to), ...(moved ? [moved] : []), ...others.slice(to)];
    sequence.forEach((start, index) => {
      startsOf(project, boardId)?.at(start.id)?.set("order", index, "user");
    });
  });
  return true;
}

/** Removes a starting point; false when it is not there. */
export function deleteStartingPoint(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: StartId,
): boolean {
  const starts = startsOf(project, boardId);
  if (!starts?.has(id)) return false;
  starts.delete(id, "user");
  return true;
}

/** Whether a flow starts or ends on one of `nodes`, or was drawn by one of them (a connector). */
function flowTouches(flow: Flow, nodes: ReadonlySet<string>): boolean {
  return (
    nodes.has(flow.from.frameId) ||
    ("frameId" in flow.to && nodes.has(flow.to.frameId)) ||
    (flow.wireframeConnectorId !== undefined && nodes.has(flow.wireframeConnectorId))
  );
}

export type NodeDeletionImpact = {
  /** Every node `deleteNodes` removes (unlocked ones with their subtree). */
  nodes: NodeId[];
  /** Flows that go with them: incoming, outgoing, or drawn by a removed connector. */
  flows: Flow[];
  startingPoints: StartingPoint[];
};

/**
 * What deleting `ids` with `deleteNodes` takes along (02 · Deletions), without changing anything:
 * the UI lists it in the warning shown before a delete that removes flows or starting points.
 */
export function nodeDeletionImpact(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[] | "board",
): NodeDeletionImpact {
  // A board owns even locked nodes and references whose targets have already gone.
  if (ids === "board")
    return {
      nodes: project.boards.at(boardId)?.record("nodes")?.ids() ?? [],
      flows: readFlows(project, boardId),
      startingPoints: readStartingPoints(project, boardId),
    };
  const nodes = nodesDeletedBy(project, boardId, ids);
  const gone: ReadonlySet<string> = new Set(nodes);
  return {
    nodes,
    flows: readFlows(project, boardId).filter((flow) => flowTouches(flow, gone)),
    startingPoints: readStartingPoints(project, boardId).filter((start) => gone.has(start.frameId)),
  };
}

/** Frames of the board that show `pageId`. */
function framesOf(project: ProjectDocAccessor, boardId: BoardId, pageId: string): Set<string> {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const frames = new Set<string>();
  for (const id of nodes?.ids() ?? []) {
    const node = nodes?.at(id)?.y;
    if (node?.get("type") === "frame" && node.get("pageId") === pageId) frames.add(id);
  }
  return frames;
}

/**
 * Orphaned reference provider for flows (M2-17): flows whose source element (`from.vid`) was in a
 * frame of the page and is among the lost vids.
 */
export const flowOrphanProvider: OrphanRefProvider = {
  kind: "flow",
  subscribe(project, onChange) {
    project.boards.y.observeDeep(onChange);
    return () => {
      project.boards.y.unobserveDeep(onChange);
    };
  },
  find({ project, pageId, lostVids }) {
    const refs: OrphanedRef[] = [];
    for (const boardId of project.boards.ids()) {
      const frames = framesOf(project, boardId, pageId);
      if (frames.size === 0) continue;
      for (const flow of readFlows(project, boardId)) {
        if (frames.has(flow.from.frameId) && lostVids.has(flow.from.vid)) {
          refs.push({ kind: "flow", id: flow.id, vid: flow.from.vid, boardId });
        }
      }
    }
    return refs;
  },
};
