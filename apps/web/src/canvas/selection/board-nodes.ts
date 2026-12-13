import { type BoardNode, readBoardNodes } from "@virta/schema/ops";
import { useMemo, useSyncExternalStore } from "react";
import { unionRects, type Rect } from "../coords";
import { sameBox } from "../nodes/node-box";
import { boundsOf } from "./transform";
import type { BoardId, ProjectDocAccessor, NodeId } from "@virta/schema";

export { readBoardNodes, type BoardNode };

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

function createBoardStore(project: ProjectDocAccessor, boardId: BoardId, active: boolean) {
  const board = active ? project.boards.at(boardId)?.y : null;
  let snapshot: readonly BoardNode[] = [];
  const read = () => {
    if (!board) return;
    const next = readBoardNodes(project, boardId);
    if (!sameBoardNodes(snapshot, next)) snapshot = next;
  };
  read();
  return {
    get: () => snapshot,
    subscribe: (notify: () => void) => {
      if (!board) return () => undefined;
      const change = () => {
        read();
        notify();
      };
      board.observeDeep(change);
      read();
      return () => board.unobserveDeep(change);
    },
  };
}

/** Route bounds can be expensive. Re-read only on board changes, never for a pointer move. */
export function useBoardNodes(project: ProjectDocAccessor, boardId: BoardId, active = true) {
  const store = useMemo(
    () => createBoardStore(project, boardId, active),
    [project, boardId, active],
  );
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
