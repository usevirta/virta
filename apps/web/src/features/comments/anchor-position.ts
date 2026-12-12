import { Vid, type Anchor, type BoardId } from "@virta/schema";
import { centerOf, rotatePoint, type HitBox, type Point, type BoardNode } from "@virta/schema/ops";
import { fitCamera } from "../../canvas/camera";
import { containsPoint } from "../../canvas/selection/hit-test";
import type { Size } from "../../canvas/coords";
import type { CommentPick, VidRectMap } from "../../canvas/frame/FrameHost";

function local(box: HitBox, point: Point) {
  const p = rotatePoint(point, centerOf(box), -box.rotation);
  return { x: p.x - box.x, y: p.y - box.y };
}
const fraction = (value: number, size: number) =>
  size > 0 ? Math.max(0, Math.min(1, value / size)) : 0;
export function rectangle(a: Point, b: Point) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(a.x - b.x),
    h: Math.abs(a.y - b.y),
  };
}

export async function makeAnchor(
  boardId: BoardId,
  nodes: readonly BoardNode[],
  start: Point,
  end: Point,
  zoom: number,
  pickers: ReadonlyMap<string, CommentPick>,
  scroll?: Point,
): Promise<Anchor> {
  const node = [...nodes]
    .reverse()
    .find((n) => n.box.type !== "group" && containsPoint(n.box, start));
  if (Math.hypot(start.x - end.x, start.y - end.y) * zoom >= 4) {
    if (node?.box.type === "frame" && containsPoint(node.box, end)) {
      return {
        kind: "area",
        boardId,
        frameId: node.id,
        rect: rectangle(local(node.box, start), local(node.box, end)),
      };
    }
    return { kind: "area", boardId, rect: rectangle(start, end) };
  }
  if (!node) return { kind: "board", boardId, ...start };
  const p = local(node.box, start);
  if (node.box.type === "frame") {
    const hit = await pickers.get(node.id)?.(p);
    const vid = Vid.safeParse(hit?.vid);
    if (hit && vid.success) {
      const { x, y, width, height } = hit.rect;
      return {
        kind: "element",
        boardId,
        frameId: node.id,
        vid: vid.data,
        rx: fraction(p.x - x, width),
        ry: fraction(p.y - y, height),
        // The picker reports viewport coordinates, the rect map uses document coordinates.
        fallback: scroll ? { x: p.x + scroll.x, y: p.y + scroll.y } : p,
      };
    }
  }
  return {
    kind: "node",
    boardId,
    nodeId: node.id,
    rx: fraction(p.x, node.box.w),
    ry: fraction(p.y, node.box.h),
  };
}

export function anchorPosition(
  a: Anchor,
  boxes: ReadonlyMap<string, HitBox>,
  rectsOf: (id: string) => VidRectMap | undefined,
  scroll?: Point,
) {
  if (a.kind === "board") return { point: { x: a.x, y: a.y }, missing: false };
  const id = a.kind === "node" ? a.nodeId : a.frameId;
  const box = id && boxes.get(id);
  if (id && !box) return null;
  const place = (p: Point) =>
    box ? rotatePoint({ x: box.x + p.x, y: box.y + p.y }, centerOf(box), box.rotation) : p;
  if (a.kind === "area") {
    const { x, y, w, h } = a.rect;
    return {
      point: place({ x: x + w, y }),
      missing: false,
      area: { ...place({ x, y }), w, h, rotation: box ? box.rotation : 0 },
    };
  }
  if (!box) return null;
  if (a.kind === "node")
    return { point: place({ x: box.w * a.rx, y: box.h * a.ry }), missing: false };
  const map = rectsOf(a.frameId);
  const rect = map?.[a.vid]?.[0];
  const p = rect ? { x: rect.x + rect.width * a.rx, y: rect.y + rect.height * a.ry } : a.fallback;
  return {
    point: place(scroll ? { x: p.x - scroll.x, y: p.y - scroll.y } : p),
    missing: map !== undefined && !rect,
  };
}

export function pinCamera(point: Point, size: Size) {
  return fitCamera({ x: point.x - 300, y: point.y - 200, w: 600, h: 400 }, size, { padding: 72 });
}
