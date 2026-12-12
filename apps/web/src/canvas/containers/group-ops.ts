import { transact, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { adoptIntoSections } from "@virta/schema/ops";
import { selectableAt, type BoardIndex } from "../selection/board-nodes";

/*
 * Selection rules for containers (03 · Node types; Figma behavior). A group is picked as a whole
 * until the user double clicks into it; from then on its members are picked one by one. A
 * section never hides its children: a click picks the child, the section's empty area picks it.
 */

/** The ancestors of a node by `parentId`, nearest first (cycles from bad data stop the walk). */
function ancestorsOf(index: BoardIndex, id: NodeId): NodeId[] {
  const chain: NodeId[] = [];
  const seen = new Set<string>([id]);
  for (let parent = index.byId.get(id)?.parentId; parent !== undefined;) {
    const node = index.byId.get(parent);
    if (!node || seen.has(node.id)) break;
    seen.add(node.id);
    chain.push(node.id);
    parent = node.parentId;
  }
  return chain;
}

/**
 * What a click on `hit` selects: inside the container the selection already sits in (a group the
 * user entered), the member of that container under the pointer; otherwise the outermost group
 * around it, or the node itself.
 */
export function pickTarget(index: BoardIndex, hit: NodeId, selection: readonly NodeId[]): NodeId {
  const contexts = new Set(
    selection.flatMap((id) => {
      const parent = index.byId.get(id)?.parentId;
      return parent === undefined ? [] : [parent];
    }),
  );
  let current = hit;
  for (const parent of ancestorsOf(index, hit)) {
    if (contexts.has(parent)) return current;
    if (index.byId.get(parent)?.box.type === "group") current = parent;
  }
  return selectableAt(index, hit);
}

/**
 * A double click on `hit` while a group around it is selected: the member of that group on the
 * way to `hit` (one level deeper). Null when no selected group contains `hit`.
 */
export function selectInside(
  index: BoardIndex,
  selection: readonly NodeId[],
  hit: NodeId,
): NodeId | null {
  const chain = [hit, ...ancestorsOf(index, hit)];
  for (let level = 1; level < chain.length; level++) {
    const container = chain[level];
    if (container === undefined || !selection.includes(container)) continue;
    if (index.byId.get(container)?.box.type !== "group") return null;
    return chain[level - 1] ?? null;
  }
  return null;
}

/**
 * The nodes a resize or rotate of `roots` changes: each root with its descendants, except what a
 * section or layout holds. Resizing the container leaves its contents in place.
 */
export function transformSetOf(index: BoardIndex, roots: readonly NodeId[]): Set<NodeId> {
  const found = new Set<NodeId>();
  const queue = [...roots];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    if (found.has(id) || !index.byId.has(id)) continue;
    found.add(id);
    if (index.byId.get(id)?.box.type !== "group") continue;
    queue.push(...(index.children.get(id) ?? []));
  }
  return found;
}

/**
 * Runs `create` (a creation tool adding one node) and puts the new node in the section it lands
 * in, as one undo step.
 */
export function placeInSection<T extends { id: NodeId }>(
  project: ProjectDocAccessor,
  boardId: BoardId,
  create: () => T,
): T {
  const created: T[] = [];
  transact(project.doc, "user", () => {
    const node = create();
    adoptIntoSections(project, boardId, [node.id]);
    created.push(node);
  });
  const [node] = created;
  if (!node) throw new Error("The creation tool added no node");
  return node;
}
