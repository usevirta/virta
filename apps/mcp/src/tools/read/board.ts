import {
  Node,
  type BoardId,
  type NodeId,
  type NodeType,
  type ProjectDocAccessor,
} from "@virta/schema";
import { readBoardNodes, type NodeBox } from "@virta/schema/ops";
import { clip, found, MAX_NODE_TEXT } from "./common";

/** A board node as agents read it: type, drawn position and size, and its content. */
export type NodeSummary = Record<string, unknown> & {
  id: string;
  type: NodeType;
  /** Position in the board's stacking order (0 = bottom). */
  z: number;
};

/** The board's name, or `not_found`. */
export function boardName(project: ProjectDocAccessor, boardId: string): string {
  const name: unknown = project.boards.at(boardId as BoardId)?.get("name");
  return found(typeof name === "string" ? name : null, "Board");
}

function text(value: string | undefined, key: string): Record<string, unknown> {
  if (value === undefined) return {};
  const clipped = clip(value, MAX_NODE_TEXT);
  return clipped.truncated
    ? { [key]: clipped.text, [`${key}Truncated`]: true }
    : { [key]: clipped.text };
}

/** The content fields of a node, by type; bulky data (freehand points) is summarized. */
function contentOf(node: Node): Record<string, unknown> {
  switch (node.type) {
    case "frame":
      return {
        pageId: node.pageId,
        snapshotId: node.snapshotId,
        viewport: node.viewport,
        clip: node.clip,
        ...(node.dataset === undefined ? {} : { dataset: node.dataset }),
        ...(node.modes === undefined ? {} : { modes: node.modes }),
      };
    case "section":
      return { fill: node.fill, role: node.role };
    case "group":
      return {};
    case "sticky":
      return {
        ...text(node.text, "text"),
        color: node.color,
        ...(node.annotates === undefined ? {} : { annotates: node.annotates }),
      };
    case "text":
      return { ...text(node.text, "text"), fontSize: node.fontSize, align: node.align };
    case "shape":
      return {
        shape: node.shape,
        fill: node.fill,
        stroke: node.stroke,
        ...text(node.text, "text"),
        ...(node.semantic === undefined ? {} : { semantic: node.semantic }),
        ...(node.component === undefined ? {} : { component: node.component }),
        ...(node.screen === undefined ? {} : { screen: node.screen }),
      };
    case "connector":
      return {
        start: node.start,
        end: node.end,
        style: node.style,
        ...text(node.label, "label"),
        ...(node.trigger === undefined ? {} : { trigger: node.trigger }),
      };
    case "freehand":
      return { stroke: node.stroke, width: node.width, pointCount: node.points.length / 2 };
    case "image":
      return { assetId: node.assetId };
  }
}

/** A node as drawn (lightweight: box only) with its stacking position. */
type Drawn = { id: string; z: number; box: NodeBox };

/** Every node of the board as drawn, in stacking order, without reading its content. */
function drawnNodes(project: ProjectDocAccessor, boardId: string): Drawn[] {
  boardName(project, boardId);
  return readBoardNodes(project, boardId as BoardId).map((node, z) => ({
    id: node.id,
    z,
    box: node.box,
  }));
}

/**
 * The content of the given drawn nodes, read only for them (connectors span their ends, groups
 * their members). Nodes a peer wrote badly are left out.
 */
function materialize(
  project: ProjectDocAccessor,
  boardId: string,
  drawn: readonly Drawn[],
): NodeSummary[] {
  const nodes = project.boards.at(boardId as BoardId)?.record("nodes");
  return drawn.flatMap(({ id, z, box }) => {
    const parsed = Node.safeParse(nodes?.get(id as NodeId));
    if (!parsed.success) return [];
    const node = parsed.data;
    return [
      {
        id: node.id,
        type: node.type,
        z,
        ...(node.name === undefined ? {} : { name: node.name }),
        ...(node.parentId === undefined ? {} : { parentId: node.parentId }),
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        rotation: box.rotation,
        locked: node.locked,
        ...contentOf(node),
      },
    ];
  });
}

/** The first nodes of a board in stacking order, with their content; `total` counts all. */
export function boardTop(project: ProjectDocAccessor, boardId: string, max: number) {
  const drawn = drawnNodes(project, boardId);
  return {
    total: drawn.length,
    nodes: materialize(project, boardId, drawn.slice(0, max)),
    truncated: drawn.length > max,
  };
}
