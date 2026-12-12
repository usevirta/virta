import { assetRefKey } from "@virta/render";
import { Node, type FrameNode, type ProjectDocAccessor } from "@virta/schema";
import { boundsOf, connectorEndsIn, readBoardNodes, StickyColor } from "@virta/schema/ops";
import { MAX_RENDER_SIDE, type RenderJob, type RenderResult } from "@virta/schema/queues";
import { thumbnailAssets } from "../render/thumbnail-assets";
import type { Db } from "@virta/schema/db";
import type { SigningKey } from "@virta/schema/signing";

export class RenderFailure extends Error {
  constructor(readonly reason: Extract<RenderResult, { failure: string }>["failure"]) {
    super(reason);
  }
}

const escapeXml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const paint = (s: string) =>
  /^(#[\da-f]{3,8}|[a-z]+|(?:rgb|hsl)a?\([\d.,% /-]+\))$/i.test(s) ? s : "none";

const stickyFills: Record<StickyColor, string> = {
  yellow: "#f3e58c",
  pink: "#f6c5d6",
  green: "#c7e8c9",
  blue: "#c9ddf6",
  violet: "#dcd3fb",
};

function drawing(node: Node, src: string) {
  const { w, h } = node;
  const rect = `width="${w}" height="${h}"`;
  const label = (s = "", size = 16, align = "center") =>
    `<text x="${align === "left" ? 0 : align === "right" ? w : w / 2}" y="${h / 2}" text-anchor="${align === "left" ? "start" : align === "right" ? "end" : "middle"}" dominant-baseline="middle" font-size="${size}">${escapeXml(s)}</text>`;
  switch (node.type) {
    case "group":
    case "connector":
      return "";
    case "section":
      return `<rect ${rect} fill="${paint(node.fill)}"/>`;
    case "sticky":
      return `<rect ${rect} fill="${stickyFills[StickyColor.catch("yellow").parse(node.color)]}"/>${label(node.text)}`;
    case "text":
      return label(node.text, node.fontSize, node.align);
    case "frame":
    case "image":
      return src ? `<image ${rect} preserveAspectRatio="none" href="${escapeXml(src)}"/>` : "";
    case "freehand":
      return `<polyline fill="none" stroke="${paint(node.stroke)}" stroke-width="${node.width}" points="${node.points.join(" ")}"/>`;
    case "shape": {
      const style = `fill="${paint(node.fill)}" stroke="${paint(node.stroke)}" stroke-width="${node.strokeWidth}"`;
      const shape =
        node.shape === "rect"
          ? `<rect ${rect} rx="${node.radius ?? 0}" ${style}/>`
          : node.shape === "ellipse"
            ? `<ellipse cx="${w / 2}" cy="${h / 2}" rx="${w / 2}" ry="${h / 2}" ${style}/>`
            : `<polygon points="${node.shape === "triangle" ? `${w / 2},0 ${w},${h} 0,${h}` : `${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`}" ${style}/>`;
      return shape + label(node.text);
    }
  }
}

export async function boardPng(
  project: ProjectDocAccessor,
  request: Extract<RenderJob["request"], { kind: "board.render" }>,
  screenshot: (frame: FrameNode) => Promise<string>,
  db: Db,
  owner: { projectId: string; workspaceId: string },
  origin: string,
  key: SigningKey,
) {
  const { boardId, nodeId } = request;
  const nodes = project.boards.at(boardId)?.record("nodes");
  if (!nodes) throw new RenderFailure("not_found");
  const drawn = readBoardNodes(project, boardId);
  const selected = drawn.find((n) => n.id === nodeId);
  const area = request.area ?? (selected && boundsOf(selected.box));
  if (!area) throw new RenderFailure("not_found");
  const { x, y } = area;
  const w = Math.max(area.w, 1),
    h = Math.max(area.h, 1);
  const scale = Math.min(1, MAX_RENDER_SIDE / Math.max(w, h));
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale));
  const visible = drawn.flatMap(({ id, box }) => {
    const r = boundsOf(box);
    if (r.x > x + w || r.y > y + h || r.x + r.w < x || r.y + r.h < y) return [];
    const parsed = Node.safeParse(nodes.get(id));
    return parsed.success ? [parsed.data] : [];
  });
  if (visible.length > 1000 || visible.filter((n) => n.type === "frame").length > 12)
    throw new RenderFailure("too_large");
  const assets = await thumbnailAssets(
    db,
    owner.projectId,
    owner.workspaceId,
    visible.flatMap((n) => (n.type === "image" ? [{ kind: "id" as const, id: n.assetId }] : [])),
    origin,
    key,
  );
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${w} ${h}" font-family="sans-serif">`;
  for (const node of visible) {
    if (node.type === "connector") {
      const source = nodes.at(node.id)?.y;
      const ends = source && connectorEndsIn(nodes.y, source);
      if (!ends) continue;
      const a = ends.start.point,
        b = ends.end.point,
        m = (a.x + b.x) / 2;
      const segment =
        node.style === "elbow"
          ? `H${m} V${b.y} H${b.x}`
          : node.style === "curved"
            ? `C${m} ${a.y} ${m} ${b.y} ${b.x} ${b.y}`
            : `L${b.x} ${b.y}`;
      const marker = (cap: "none" | "arrow" | "dot") => {
        if (cap === "none") return "none";
        const id = node.id + "-" + cap;
        const shape =
          cap === "arrow" ? '<path d="M0 0 L6 3 L0 6Z"/>' : '<circle cx="3" cy="3" r="2"/>';
        svg += `<defs><marker id="${id}" orient="auto-start-reverse" markerWidth="6" markerHeight="6" refX="${cap === "arrow" ? 6 : 3}" refY="3" fill="${paint(node.stroke)}">${shape}</marker></defs>`;
        return `url(#${id})`;
      };
      const start = marker(node.startCap);
      const end = node.startCap === node.endCap ? start : marker(node.endCap);
      svg += `<path marker-start="${start}" marker-end="${end}" d="M${a.x} ${a.y} ${segment}" fill="none" stroke="${paint(node.stroke)}" stroke-width="2" stroke-dasharray="${node.dashed ? "6 4" : "none"}"/><text x="${m}" y="${(a.y + b.y) / 2}">${escapeXml(node.label ?? "")}</text>`;
    } else {
      const src =
        node.type === "frame"
          ? "data:image/png;base64," + (await screenshot(node))
          : node.type === "image"
            ? (assets.signed.get(assetRefKey({ kind: "id", id: node.assetId })) ?? "")
            : "";
      svg += `<g transform="translate(${node.x} ${node.y}) rotate(${node.rotation} ${node.w / 2} ${node.h / 2})">${drawing(node, src)}</g>`;
    }
    if (svg.length > 16 * 1024 * 1024) throw new RenderFailure("too_large");
  }
  return {
    width,
    height,
    autoHeight: false,
    snapshot: false,
    resources: new Set(assets.signed.values()),
    html: '<!doctype html><body style="margin:0;overflow:hidden">' + svg + "</svg>",
  };
}
