import { z } from "zod";
import { connectorEndsIn } from "./connector-geometry";
import { boundsOf, readNodeBox, type NodeBox } from "./geometry";
import { readZOrder } from "./z-order";
import type { BoardId, NodeId, ProjectDocAccessor } from "../index";
import type * as Y from "yjs";

/** One node of the board as selection sees it. */
export type BoardNode = {
  id: NodeId;
  box: NodeBox;
  locked: boolean;
  parentId: string | undefined;
};

const Locked = z.boolean().catch(false);
const ParentId = z.string().optional().catch(undefined);

/** The box of a connector: around its two ends as drawn now (they follow attached nodes). */
function connectorBox(nodes: Y.Map<unknown>, source: Y.Map<unknown>, box: NodeBox): NodeBox | null {
  const ends = connectorEndsIn(nodes, source);
  if (!ends) return null;
  const { start, end } = ends;
  const x = Math.min(start.point.x, end.point.x);
  const y = Math.min(start.point.y, end.point.y);
  return {
    ...box,
    x,
    y,
    w: Math.max(start.point.x, end.point.x) - x,
    h: Math.max(start.point.y, end.point.y) - y,
    rotation: 0,
  };
}

/**
 * Valid nodes of a board in z-order (last = on top). Nodes a peer wrote badly are left out.
 * Boxes are read as they are drawn: a connector spans its ends, which follow attached nodes, and
 * a group (no background of its own) spans its members, so it stays right while members move, go
 * or arrive from peers. A group with no member left is not listed.
 */
export function readBoardNodes(project: ProjectDocAccessor, boardId: BoardId): BoardNode[] {
  const board = project.boards.at(boardId);
  const nodes = board?.record("nodes");
  const result: BoardNode[] = [];
  for (const id of readZOrder(project, boardId)) {
    const source = nodes?.at(id)?.y;
    const stored = source ? readNodeBox(source) : null;
    const box =
      stored?.type === "connector" && nodes && source
        ? connectorBox(nodes.y, source, stored)
        : stored;
    if (!source || !box) continue;
    result.push({
      id,
      box,
      locked: Locked.parse(source.get("locked")),
      parentId: ParentId.parse(source.get("parentId")),
    });
  }
  return withGroupBounds(result);
}

/** Replaces the box of every group by the bounds of its members; drops groups without any. */
function withGroupBounds(list: readonly BoardNode[]): BoardNode[] {
  const children = new Map<string, BoardNode[]>();
  for (const node of list) {
    if (node.parentId === undefined) continue;
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  const bounds = new Map<string, NodeBox | null>();
  const boundsOfGroup = (group: BoardNode, visiting: Set<string>): NodeBox | null => {
    const known = bounds.get(group.id);
    if (known !== undefined) return known;
    // A parent cycle (bad data) has no bounds.
    if (visiting.has(group.id)) return null;
    visiting.add(group.id);
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const child of children.get(group.id) ?? []) {
      const box = child.box.type === "group" ? boundsOfGroup(child, visiting) : child.box;
      if (!box) continue;
      const rect = boundsOf(box);
      left = Math.min(left, rect.x);
      top = Math.min(top, rect.y);
      right = Math.max(right, rect.x + rect.w);
      bottom = Math.max(bottom, rect.y + rect.h);
    }
    visiting.delete(group.id);
    const result = Number.isFinite(left)
      ? { ...group.box, x: left, y: top, w: right - left, h: bottom - top, rotation: 0 }
      : null;
    bounds.set(group.id, result);
    return result;
  };
  return list.flatMap((node) => {
    if (node.box.type !== "group") return [node];
    const box = boundsOfGroup(node, new Set());
    return box ? [{ ...node, box }] : [];
  });
}
