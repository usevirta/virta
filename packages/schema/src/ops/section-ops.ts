import { z } from "zod";
import {
  newId,
  SectionNode,
  transact,
  type BoardId,
  type Node,
  type NodeId,
  type ProjectDocAccessor,
} from "../index";
import { disambiguateScreen, isWireframeContainer, wireframeSection } from "../ydoc/wireframe-ops";
import { readBoardNodes, type BoardNode } from "./board-nodes";
import { boundsOf, centerOf, corners, rotatePoint, type Rect } from "./geometry";
import { blockKeys, createNode } from "./node-ops";
import { readZOrder, writeZKeys, zKeysFor } from "./z-order";

/*
 * Sections (03 · Node types, 01 · Section): named areas with a fill that hold nodes. A node
 * dropped inside a section becomes its child (`parentId`) and moves with it; dropped outside, it
 * leaves. A section and its children are one block of the z-order, the section below them.
 */

/** The section palette (mock `SECTION_FILL`): the stored `fill` is one of these keys. */
export const SECTION_COLORS = ["violet", "blue", "yellow", "gray", "green"] as const;
export type SectionColor = (typeof SECTION_COLORS)[number];
export const SectionColor = z.enum(SECTION_COLORS);
export const DEFAULT_SECTION_COLOR: SectionColor = "green";
/** Size of a section placed with a click (mock: 1200 x 800). */
export const SECTION_SIZE = { w: 1200, h: 800 } as const;

/** A stored section fill, or the default when it is not a palette key. */
export function sectionColorOf(value: unknown): SectionColor {
  const parsed = SectionColor.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_SECTION_COLOR;
}

const inside = (outer: Rect, inner: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

/** Nodes a section can hold: everything but connectors (drawn from their ends) and itself. */
const holdable = (node: BoardNode) => node.box.type !== "connector";

/**
 * Adds a section in one user transaction. The top-level nodes it fully covers (not locked, not
 * connectors) become its children, stacked right above it; with none, it goes on top.
 */
export function createSection(
  project: ProjectDocAccessor,
  boardId: BoardId,
  input: Rect & { name: string; fill?: SectionColor },
): SectionNode {
  const board = readBoardNodes(project, boardId);
  const live = new Set(board.map((node) => node.id));
  const adopted = board
    .filter(
      (node) =>
        holdable(node) &&
        !node.locked &&
        (node.parentId === undefined || !live.has(node.parentId as NodeId)) &&
        inside(input, boundsOf(node.box)),
    )
    .map((node) => node.id);
  const id = newId<"NodeId">();
  const section = {
    id,
    type: "section",
    x: input.x,
    y: input.y,
    w: input.w,
    h: input.h,
    rotation: 0,
    locked: false,
    name: input.name,
    fill: input.fill ?? DEFAULT_SECTION_COLOR,
    role: "default",
  } satisfies Node;
  const nodes = project.boards.at(boardId)?.record("nodes");
  transact(project.doc, "user", () => {
    createNode(project, boardId, section);
    if (adopted.length === 0) return;
    writeZKeys(project, boardId, blockKeys(project, boardId, id, adopted), "user");
    for (const child of adopted) nodes?.at(child)?.set("parentId", id, "user");
  });
  return SectionNode.parse(nodes?.get(id));
}

/** Ids of the node and everything below it by `parentId`. */
function subtreeOf(board: readonly BoardNode[], id: NodeId): Set<string> {
  const found = new Set<string>([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const node of board) {
      if (!found.has(node.id) && node.parentId !== undefined && found.has(node.parentId)) {
        found.add(node.id);
        grew = true;
      }
    }
  }
  return found;
}

/**
 * After nodes were dropped (moved or placed): each one whose center lies in a section becomes a
 * child of the smallest such section. Within wireframes the smallest enclosing layout or screen
 * takes precedence. A top-level node or a section child outside every
 * section goes back to the top level. Nodes inside a group, sections and connectors keep their
 * parent. A node entering a section from below it is stacked on top of the section's block. One
 * user transaction; returns the ids whose parent changed.
 */
export function adoptIntoSections(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  sectionId?: NodeId,
): NodeId[] {
  const nodes = project.boards.at(boardId)?.record("nodes");
  if (!nodes) return [];
  const board = readBoardNodes(project, boardId);
  const byId = new Map<string, BoardNode>(board.map((node) => [node.id, node]));
  const sections = board.filter((node) => node.box.type === "section");
  const containers = board
    .filter(({ id, box }) => {
      const source = box.type === "shape" ? nodes.at(id)?.y : undefined;
      return source && isWireframeContainer(source);
    })
    .sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h);
  const changed: NodeId[] = [];
  transact(project.doc, "user", () => {
    // Resolve larger containers first when several enter a section together.
    const dropping = new Set(ids);
    const ordered = [...containers]
      .reverse()
      .filter((c) => dropping.delete(c.id))
      .map((c) => c.id);
    for (const id of [...ordered, ...dropping]) {
      const node = byId.get(id);
      if (!node || !holdable(node) || node.box.type === "section") continue;
      const parent = node.parentId === undefined ? undefined : byId.get(node.parentId);
      if (parent && parent.box.type !== "section" && parent.box.type !== "shape") continue;
      const own = subtreeOf(board, id);
      const rect = boundsOf(node.box);
      const center = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      let target = sectionId
        ? sections.find((section) => section.id === sectionId && !own.has(section.id))
        : sections
            .filter((section) => !own.has(section.id))
            .filter((section) => {
              const area = boundsOf(section.box);
              return (
                center.x > area.x &&
                center.x < area.x + area.w &&
                center.y > area.y &&
                center.y < area.y + area.h
              );
            })
            .sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h)[0];
      if (sectionId && !target) continue;
      if (!sectionId && target && nodes.at(target.id)?.y.get("role") === "wireframe") {
        const sectionId = target.id;
        const points = corners(node.box);
        target =
          containers.find((candidate) => {
            if (own.has(candidate.id)) return false;
            const box = candidate.box;
            const origin = centerOf(box);
            if (
              !points.every((point) => {
                const local = rotatePoint(point, origin, -box.rotation);
                return (
                  local.x >= box.x &&
                  local.x <= box.x + box.w &&
                  local.y >= box.y &&
                  local.y <= box.y + box.h
                );
              })
            )
              return false;
            const source = nodes.at(candidate.id)?.y;
            return source && wireframeSection(source) === sectionId;
          }) ?? target;
      }
      if (target?.id === parent?.id) continue;
      node.parentId = target?.id;
      nodes.at(id)?.update({ parentId: target?.id }, "user");
      if (target) disambiguateScreen(project, boardId, id);
      changed.push(id);
      if (target) raiseAbove(project, boardId, id, target.id, board);
    }
  });
  return changed;
}

/** Stacks the node's block on top of the section's block when it sits below the section. */
function raiseAbove(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  sectionId: NodeId,
  board: readonly BoardNode[],
): void {
  const order = readZOrder(project, boardId);
  const block = subtreeOf(board, id);
  if (order.indexOf(id) > order.indexOf(sectionId)) return;
  const moving = order.filter((entry) => block.has(entry));
  const rest = order.filter((entry) => !block.has(entry));
  const sectionBlock = subtreeOf(board, sectionId);
  const top = rest.reduce((last, entry, index) => (sectionBlock.has(entry) ? index : last), -1);
  const next = [...rest.slice(0, top + 1), ...moving, ...rest.slice(top + 1)];
  writeZKeys(project, boardId, zKeysFor(project, boardId, next, new Set(moving)), "user");
}
