import { readNodeBox } from "@virta/schema/ops";
import { unionRects, type Rect } from "../coords";
import type { NodeBox } from "@virta/schema/ops";
import type * as Y from "yjs";

export function sameBox(a: NodeBox | null, b: NodeBox | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.type === b.type &&
    a.shape === b.shape &&
    a.radius === b.radius &&
    a.x === b.x &&
    a.y === b.y &&
    a.w === b.w &&
    a.h === b.h &&
    a.rotation === b.rotation &&
    a.name === b.name &&
    a.pageId === b.pageId
  );
}

/** Axis-aligned bounds of a node rotated (degrees) around its center. */
export function rotatedBounds(box: Pick<NodeBox, "x" | "y" | "w" | "h" | "rotation">): Rect {
  if (box.rotation % 360 === 0) return { x: box.x, y: box.y, w: box.w, h: box.h };
  const angle = (box.rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  const w = box.w * cos + box.h * sin;
  const h = box.w * sin + box.h * cos;
  return { x: box.x + box.w / 2 - w / 2, y: box.y + box.h / 2 - h / 2, w, h };
}

/** Bounds of every valid node, for "zoom to fit"; null when the board has none. */
export function contentBounds(nodes: Iterable<Y.Map<unknown>>): Rect | null {
  const rects: Rect[] = [];
  for (const node of nodes) {
    const box = readNodeBox(node);
    if (box) rects.push(rotatedBounds(box));
  }
  return unionRects(rects);
}

export { MAX_COORD, MAX_SIZE, NodeBox, readNodeBox } from "@virta/schema/ops";
