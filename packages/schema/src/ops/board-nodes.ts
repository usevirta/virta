import { z } from "zod";
import { connectorEndsIn } from "./connector-geometry";
import { readNodeBox, type NodeBox } from "./geometry";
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
 * Boxes are read as they are drawn: a connector spans its ends, which follow attached nodes.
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
  return result;
}
