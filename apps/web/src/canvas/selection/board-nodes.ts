import { z } from "zod";
import { unionRects, type Rect } from "../coords";
import { readNodeBox, sameBox, type NodeBox } from "../nodes/node-box";
import { boundsOf } from "./transform";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";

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
  const seen = new Set<string>();
  const result: BoardNode[] = [];
  for (const id of board?.list("zOrder")?.toArray() ?? []) {
    if (seen.has(id)) continue;
    seen.add(id);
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

export function sameBoardNodes(a: readonly BoardNode[], b: readonly BoardNode[]): boolean {
  return (
    a.length === b.length &&
    a.every((node, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        node.id === other.id &&
        node.locked === other.locked &&
        node.parentId === other.parentId &&
        sameBox(node.box, other.box)
      );
    })
  );
}

/** Index of the nodes by id plus the children of each node, for ancestry and subtree lookups. */
export type BoardIndex = {
  nodes: readonly BoardNode[];
  byId: ReadonlyMap<string, BoardNode>;
  children: ReadonlyMap<string, readonly NodeId[]>;
};

export function indexNodes(nodes: readonly BoardNode[]): BoardIndex {
  const byId = new Map<string, BoardNode>(nodes.map((node) => [node.id, node]));
  const children = new Map<string, NodeId[]>();
  for (const node of nodes) {
    if (node.parentId === undefined || !byId.has(node.parentId)) continue;
    children.set(node.parentId, [...(children.get(node.parentId) ?? []), node.id]);
  }
  return { nodes, byId, children };
}

/** The node and everything below it by `parentId`. */
export function subtreeOf(index: BoardIndex, rootIds: Iterable<NodeId>): Set<NodeId> {
  const found = new Set<NodeId>();
  const queue = [...rootIds];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (found.has(id) || !index.byId.has(id)) continue;
    found.add(id);
    queue.push(...(index.children.get(id) ?? []));
  }
  return found;
}

/**
 * What a click on a node selects: the outermost group around it (a group is picked as a whole),
 * or the node itself when it is not inside one.
 */
export function selectableAt(index: BoardIndex, id: NodeId): NodeId {
  let current = id;
  const guard = new Set<string>();
  let selected = id;
  for (;;) {
    const parentId = index.byId.get(current)?.parentId;
    if (parentId === undefined || guard.has(parentId)) return selected;
    guard.add(parentId);
    const parent = index.byId.get(parentId);
    if (parent?.box.type === "group") selected = parent.id;
    if (!parent) return selected;
    current = parent.id;
  }
}

/** A node can be transformed when neither it nor anything below it is locked. */
export function isTransformable(index: BoardIndex, id: NodeId): boolean {
  return ![...subtreeOf(index, [id])].some((member) => index.byId.get(member)?.locked);
}

/** Bounds of the given nodes (rotation included); null when none exists. For zoom to selection. */
export function boundsOfNodes(nodes: readonly BoardNode[], ids: readonly NodeId[]): Rect | null {
  const wanted = new Set<string>(ids);
  return unionRects(nodes.filter((node) => wanted.has(node.id)).map((node) => boundsOf(node.box)));
}

/** The top-level selectable ids of a board, for select all. */
export function selectableIds(index: BoardIndex): NodeId[] {
  return index.nodes.filter((node) => selectableAt(index, node.id) === node.id).map((n) => n.id);
}
