import { transact, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { moveNodes } from "@virta/schema/ops";
import { indexNodes, isTransformable, readBoardNodes } from "./selection/board-nodes";
import { boundsOf } from "./selection/transform";
import type { Point, Rect } from "./coords";

export type AlignMode = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";

/** A selected node as align sees it: its axis-aligned bounds, and whether it may move. */
export type Placed = { id: NodeId; rect: Rect; locked?: boolean };

const round = (value: number) => Math.round(value * 100) / 100;

function nonZero(deltas: Map<NodeId, Point>, id: NodeId, dx: number, dy: number): void {
  const x = round(dx);
  const y = round(dy);
  if (x !== 0 || y !== 0) deltas.set(id, { x, y });
}

/**
 * Offsets that line the items up with the bounds of the whole selection (locked items included,
 * they only do not move). Fewer than two items align nothing.
 */
export function alignDeltas(items: readonly Placed[], mode: AlignMode): Map<NodeId, Point> {
  const deltas = new Map<NodeId, Point>();
  if (items.length < 2) return deltas;
  const x1 = Math.min(...items.map((i) => i.rect.x));
  const y1 = Math.min(...items.map((i) => i.rect.y));
  const x2 = Math.max(...items.map((i) => i.rect.x + i.rect.w));
  const y2 = Math.max(...items.map((i) => i.rect.y + i.rect.h));
  for (const { id, rect, locked } of items) {
    if (locked) continue;
    switch (mode) {
      case "left":
        nonZero(deltas, id, x1 - rect.x, 0);
        break;
      case "center":
        nonZero(deltas, id, (x1 + x2) / 2 - (rect.x + rect.w / 2), 0);
        break;
      case "right":
        nonZero(deltas, id, x2 - (rect.x + rect.w), 0);
        break;
      case "top":
        nonZero(deltas, id, 0, y1 - rect.y);
        break;
      case "middle":
        nonZero(deltas, id, 0, (y1 + y2) / 2 - (rect.y + rect.h / 2));
        break;
      case "bottom":
        nonZero(deltas, id, 0, y2 - (rect.y + rect.h));
        break;
    }
  }
  return deltas;
}

/**
 * Offsets that leave equal gaps between the items along an axis: the outermost two stay, the ones
 * between them move. Locked items are left out. Fewer than three movable items distribute nothing.
 */
export function distributeDeltas(
  items: readonly Placed[],
  axis: DistributeAxis,
): Map<NodeId, Point> {
  const deltas = new Map<NodeId, Point>();
  const horizontal = axis === "horizontal";
  const start = (rect: Rect) => (horizontal ? rect.x : rect.y);
  const length = (rect: Rect) => (horizontal ? rect.w : rect.h);
  const movable = items
    .filter((item) => !item.locked)
    .sort((a, b) => start(a.rect) - start(b.rect) || length(a.rect) - length(b.rect));
  const first = movable[0];
  const last = movable.at(-1);
  if (!first || !last || movable.length < 3) return deltas;
  const end = start(last.rect) + length(last.rect);
  const used = movable.reduce((sum, item) => sum + length(item.rect), 0);
  const gap = (end - start(first.rect) - used) / (movable.length - 1);
  let cursor = start(first.rect) + length(first.rect) + gap;
  for (const item of movable.slice(1, -1)) {
    const delta = cursor - start(item.rect);
    nonZero(deltas, item.id, horizontal ? delta : 0, horizontal ? 0 : delta);
    cursor += length(item.rect) + gap;
  }
  return deltas;
}

/** Selected nodes that are not inside another selected node, with their bounds and lock state. */
function placedNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
): Placed[] {
  const index = indexNodes(readBoardNodes(project, boardId));
  const chosen = new Set<string>(ids);
  const insideChosen = (id: NodeId): boolean => {
    const seen = new Set<string>();
    for (
      let parent = index.byId.get(id)?.parentId;
      parent !== undefined && !seen.has(parent);
      parent = index.byId.get(parent)?.parentId
    ) {
      if (chosen.has(parent)) return true;
      seen.add(parent);
    }
    return false;
  };
  return ids.flatMap((id) => {
    const node = index.byId.get(id);
    if (!node || insideChosen(id)) return [];
    return [{ id, rect: boundsOf(node.box), locked: !isTransformable(index, id) }];
  });
}

/** Moves the nodes in one transaction (one undo step); each carries its descendants. */
function applyDeltas(
  project: ProjectDocAccessor,
  boardId: BoardId,
  deltas: ReadonlyMap<NodeId, Point>,
): number {
  if (deltas.size === 0) return 0;
  transact(project.doc, "user", () => {
    for (const [id, delta] of deltas) moveNodes(project, boardId, [id], delta.x, delta.y);
  });
  return deltas.size;
}

/** Aligns the nodes to the selection bounds. Returns how many moved. */
export function alignNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  mode: AlignMode,
): number {
  return applyDeltas(project, boardId, alignDeltas(placedNodes(project, boardId, ids), mode));
}

/** Distributes the nodes with equal gaps along an axis. Returns how many moved. */
export function distributeNodes(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  axis: DistributeAxis,
): number {
  return applyDeltas(project, boardId, distributeDeltas(placedNodes(project, boardId, ids), axis));
}

export type AlignCommand =
  | { combo: string; kind: "align"; mode: AlignMode }
  | { combo: string; kind: "distribute"; axis: DistributeAxis };

/** Figma bindings for the commands; the shortcut registry of the canvas registers them. */
export const ALIGN_COMMANDS: readonly AlignCommand[] = [
  { combo: "alt+a", kind: "align", mode: "left" },
  { combo: "alt+h", kind: "align", mode: "center" },
  { combo: "alt+d", kind: "align", mode: "right" },
  { combo: "alt+w", kind: "align", mode: "top" },
  { combo: "alt+v", kind: "align", mode: "middle" },
  { combo: "alt+s", kind: "align", mode: "bottom" },
  { combo: "mod+alt+h", kind: "distribute", axis: "horizontal" },
  { combo: "mod+alt+v", kind: "distribute", axis: "vertical" },
];

/** Stable key of a command, for its shortcut id and label (`align.left`, `distribute.horizontal`). */
export function alignKey(command: AlignCommand): string {
  return command.kind === "align" ? `align.${command.mode}` : `distribute.${command.axis}`;
}

/** Runs a command on the nodes; returns how many moved. */
export function runAlignCommand(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  command: AlignCommand,
): number {
  return command.kind === "align"
    ? alignNodes(project, boardId, ids, command.mode)
    : distributeNodes(project, boardId, ids, command.axis);
}
