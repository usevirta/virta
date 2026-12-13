import { assetRefKey } from "@virta/render";
import { Node, type FrameNode, type ProjectDocAccessor } from "@virta/schema";
import {
  boundsOf,
  connectorCapPath,
  connectorEndsIn,
  connectorDisplayLabel,
  routeConnector,
  readBoardNodes,
  StickyColor,
} from "@virta/schema/ops";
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
  const renderBounds = (item: (typeof drawn)[number]) => {
    const rect = boundsOf(item.box);
    if (item.box.type !== "connector") return rect;
    const node = nodes.get(item.id);
    const source = nodes.at(item.id)?.y;
    const label = node?.type === "connector" && source && connectorDisplayLabel(source, node.label);
    const padX = label ? Math.min(280, 24 + label.length * 12) : 22;
    const padY = label ? 60 : 22;
    return { x: rect.x - padX, y: rect.y - padY, w: rect.w + 2 * padX, h: rect.h + 2 * padY };
  };
  const area = request.area ?? (selected && renderBounds(selected));
  if (!area) throw new RenderFailure("not_found");
  const { x, y } = area;
  const w = Math.max(area.w, 1),
    h = Math.max(area.h, 1);
  const scale = Math.min(1, MAX_RENDER_SIDE / Math.max(w, h));
  const width = Math.max(1, Math.round(w * scale)),
    height = Math.max(1, Math.round(h * scale));
  const visible = drawn.flatMap((item) => {
    const { id } = item;
    const r = renderBounds(item);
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
      const route = routeConnector(node.style, ends.start, ends.end, ends.view);
      const stroke = paint(node.stroke);
      svg += `<g stroke="${stroke}" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${route.d}" stroke-dasharray="${node.dashed ? (node.proposalId ? "22 14" : "14 10") : "none"}"/>`;
      for (const which of ["start", "end"] as const) {
        const cap = node[`${which}Cap`];
        if (cap === "none") continue;
        const path = connectorCapPath(cap, ends[which].point, route[`${which}Tip`]);
        svg += `<path d="${path}" ${cap === "dot" || cap === "triangle" ? `fill="${stroke}" stroke="none"` : ""}/>`;
      }
      svg += "</g>";
      const label = connectorDisplayLabel(source, node.label);
      if (label) {
        const { x, y } = route.label;
        svg += `<foreignObject x="${x - 300}" y="${y - 60}" width="600" height="120"><div xmlns="http://www.w3.org/1999/xhtml" style="display:grid;place-items:center;height:100%"><span style="box-sizing:border-box;max-width:560px;padding:6px 18px;background:white;border:2px solid #e4e4e7;border-radius:999px;color:#16191e;font:600 22px/1.3 sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;text-align:center">${escapeXml(label)}</span></div></foreignObject>`;
      }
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
