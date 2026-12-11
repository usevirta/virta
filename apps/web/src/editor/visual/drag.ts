import type { VidRect } from "@virta/runtime/protocol";

/*
 * Drag to reorder in frame edit mode (04 · Visual editor): where the dragged element lands among
 * its siblings. Everything is computed on the host from the rect map the runtime already reports
 * (frame document pixels) and the parent's layout from `getElementInfo`, so the runtime needs no
 * code of its own for it.
 *
 * The parent's `display` and `flex-direction` give the flow; the rects correct it where the
 * runtime reports nothing: a line whose siblings run backwards (`direction: rtl`) is reversed, and
 * a grid whose second child sits under the first (`grid-auto-flow: column`, one column) flows in
 * columns. Not handled: CSS `order` (a move changes the source order, not the order value, so the
 * element can land elsewhere than the line shows) and a `display: contents` parent (its children
 * follow the grandparent's flow, taken as a column here).
 */

/** How the parent lays its children out: along rows (x first) or columns (y first). */
export type Flow = { axis: "row" | "column"; reverse: boolean };

/**
 * The flow of a container: flex follows its direction, grid places row after row (its default
 * auto flow), anything else stacks its children in a column.
 */
export function flowOf(parent: { display: string; flexDirection: string } | null): Flow {
  const display = parent?.display ?? "block";
  if (display === "flex" || display === "inline-flex") {
    const direction = parent?.flexDirection ?? "row";
    return {
      axis: direction.startsWith("column") ? "column" : "row",
      reverse: direction.endsWith("-reverse"),
    };
  }
  if (display === "grid" || display === "inline-grid") return { axis: "row", reverse: false };
  return { axis: "column", reverse: false };
}

/**
 * The flow of a container corrected by where its children render: a grid whose first two
 * rendered children (in source order) stack in a column flows in columns.
 */
export function renderedFlow(
  parent: { display: string; flexDirection: string } | null,
  siblings: readonly DropSibling[],
): Flow {
  const flow = flowOf(parent);
  const grid = parent?.display === "grid" || parent?.display === "inline-grid";
  const [first, second] = siblings;
  if (!grid || !first || !second) return flow;
  const a = first.rect;
  const b = second.rect;
  const overlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const stacked = overlap > Math.min(a.width, b.width) / 2 && b.y >= a.y + a.height / 2;
  return stacked ? { axis: "column", reverse: false } : flow;
}

/** A sibling the element can land next to: its index among the siblings once the element is out. */
export type DropSibling = { index: number; rect: VidRect };

/**
 * Where the element lands: `index` among the siblings once it is taken out (as `moveTo` counts),
 * and the insertion line to draw, a zero-thickness rect across the line of siblings.
 */
export type DropTarget = { index: number; line: VidRect };

type Axes = {
  main: "x" | "y";
  mainSize: "width" | "height";
  cross: "x" | "y";
  crossSize: "width" | "height";
};

const ROW: Axes = { main: "x", mainSize: "width", cross: "y", crossSize: "height" };
const COLUMN: Axes = { main: "y", mainSize: "height", cross: "x", crossSize: "width" };

type Line = { start: number; end: number; items: DropSibling[] };

/**
 * Groups siblings into the lines the layout wrapped them into (rows of a wrapping row or a grid,
 * columns of a wrapping column): siblings whose cross ranges overlap by more than half the smaller
 * one share a line. Items keep their sibling order.
 */
function linesOf(siblings: readonly DropSibling[], axes: Axes): Line[] {
  const lines: Line[] = [];
  for (const sibling of siblings) {
    const start = sibling.rect[axes.cross];
    const end = start + sibling.rect[axes.crossSize];
    const line = lines.find((candidate) => {
      const overlap = Math.min(end, candidate.end) - Math.max(start, candidate.start);
      return overlap > Math.min(end - start, candidate.end - candidate.start) / 2;
    });
    if (line) {
      line.items.push(sibling);
      line.start = Math.min(line.start, start);
      line.end = Math.max(line.end, end);
    } else {
      lines.push({ start, end, items: [sibling] });
    }
  }
  return lines;
}

/**
 * Where an element dragged to `point` lands among `siblings` (in source order, without the
 * element; siblings that do not render are left out by the caller but keep their indices): in the
 * line of siblings nearest the point across the flow, before the first sibling whose middle the
 * point has not passed along it, or after the line. Null without siblings to land next to.
 */
export function dropTarget(
  siblings: readonly DropSibling[],
  point: { x: number; y: number },
  flow: Flow,
): DropTarget | null {
  const axes = flow.axis === "row" ? ROW : COLUMN;
  const lines = linesOf(siblings, axes);
  const across = point[axes.cross];
  let best: Line | null = null;
  let bestDistance = Infinity;
  for (const line of lines) {
    const distance = across < line.start ? line.start - across : Math.max(0, across - line.end);
    if (distance < bestDistance) {
      best = line;
      bestDistance = distance;
    }
  }
  if (!best) return null;
  const along = point[axes.main];
  const first = best.items[0]!;
  const last = best.items[best.items.length - 1]!;
  // A line of several siblings shows its own direction (reversed by `direction: rtl` too).
  const reverse = first === last ? flow.reverse : first.rect[axes.main] > last.rect[axes.main];
  const before = best.items.find((item) => {
    const middle = item.rect[axes.main] + item.rect[axes.mainSize] / 2;
    return reverse ? along > middle : along < middle;
  });
  const edgeOf = (item: DropSibling, leading: boolean) =>
    leading === !reverse ? item.rect[axes.main] : item.rect[axes.main] + item.rect[axes.mainSize];
  const index = before ? before.index : last.index + 1;
  const edge = before ? edgeOf(before, true) : edgeOf(last, false);
  const line: VidRect =
    flow.axis === "row"
      ? { x: edge, y: best.start, width: 0, height: best.end - best.start }
      : { x: best.start, y: edge, width: best.end - best.start, height: 0 };
  return { index, line };
}

/** The rect of each sibling but the dragged one, with its index once the dragged one is out. */
export function dropSiblings(
  siblings: readonly string[],
  vid: string,
  rects: Readonly<Record<string, readonly VidRect[]>>,
): DropSibling[] {
  const result: DropSibling[] = [];
  let index = 0;
  for (const sibling of siblings) {
    if (sibling === vid) continue;
    const rect = rects[sibling]?.[0];
    if (rect && (rect.width > 0 || rect.height > 0)) result.push({ index, rect });
    index += 1;
  }
  return result;
}

/** A pixel offset written for a dragged absolute element (`top`/`left`), from its computed value. */
export function movedOffset(computed: string | undefined, delta: number): string {
  const start = Number.parseFloat(computed ?? "");
  return `${Math.round((Number.isFinite(start) ? start : 0) + delta)}px`;
}

/**
 * The offsets written for an absolute element dragged by (dx, dy): on each axis the side it is
 * anchored to keeps the anchor, so its size does not change. An element whose written
 * declarations set `right` without `left` moves by `right` (and likewise `bottom` without `top`);
 * any other moves by `left` and `top`.
 */
export function movedPosition(
  computed: Readonly<Record<string, string>>,
  declared: Readonly<Record<string, string>> | null,
  dx: number,
  dy: number,
): Record<string, string> {
  const fromRight = declared?.right !== undefined && declared.left === undefined;
  const fromBottom = declared?.bottom !== undefined && declared.top === undefined;
  return {
    ...(fromBottom
      ? { bottom: movedOffset(computed.bottom, -dy) }
      : { top: movedOffset(computed.top, dy) }),
    ...(fromRight
      ? { right: movedOffset(computed.right, -dx) }
      : { left: movedOffset(computed.left, dx) }),
  };
}
