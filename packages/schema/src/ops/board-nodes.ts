import { z } from "zod";
import { readNodeBox, type NodeBox } from "./geometry";
import { readZOrder } from "./z-order";
import type { BoardId, NodeId, ProjectDocAccessor } from "../index";

/** One node of the board as selection sees it. */
export type BoardNode = {
  id: NodeId;
  box: NodeBox;
  locked: boolean;
  parentId: string | undefined;
};

const Locked = z.boolean().catch(false);
const ParentId = z.string().optional().catch(undefined);

/** Valid nodes of a board in z-order (last = on top). Nodes a peer wrote badly are left out. */
export function readBoardNodes(project: ProjectDocAccessor, boardId: BoardId): BoardNode[] {
  const board = project.boards.at(boardId);
  const nodes = board?.record("nodes");
  const result: BoardNode[] = [];
  for (const id of readZOrder(project, boardId)) {
    const source = nodes?.at(id)?.y;
    const box = source ? readNodeBox(source) : null;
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
