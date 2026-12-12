import {
  newId,
  transact,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
  type WireframeBlock,
} from "../../index";
import { readBreakpointSettings } from "../../ops/breakpoint-ops";
import { createConnector } from "../../ops/connector-ops";
import { createNode } from "../../ops/node-ops";
import { DEFAULT_SECTION_COLOR } from "../../ops/section-ops";
import { SHAPE_DEFAULTS } from "../../ops/whiteboard-ops";

type Screen = {
  title: string;
  blocks: readonly (readonly [type: WireframeBlock, text: string, target?: string])[];
};

/** Text keys are resolved once, before writing ordinary editable board nodes. */
export const wireframeTemplates = {
  login: [
    {
      title: "login",
      blocks: [
        ["heading", "welcome"],
        ["input", "email"],
        ["input", "password"],
        ["checkbox", "remember"],
        ["button", "signIn", "account"],
      ],
    },
    {
      title: "account",
      blocks: [
        ["heading", "signedIn"],
        ["avatar", "profile"],
        ["button", "signOut", "login"],
      ],
    },
  ],
  listDetail: [
    {
      title: "catalog",
      blocks: [
        ["heading", "catalog"],
        ["search", "search"],
        ["list", "products"],
        ["button", "details", "product"],
      ],
    },
    {
      title: "product",
      blocks: [
        ["image", "photo"],
        ["heading", "product"],
        ["paragraph", "description"],
        ["button", "back", "catalog"],
      ],
    },
  ],
  checkout: [
    {
      title: "cart",
      blocks: [
        ["heading", "cart"],
        ["list", "items"],
        ["text", "total"],
        ["button", "continue", "payment"],
      ],
    },
    {
      title: "payment",
      blocks: [
        ["heading", "payment"],
        ["input", "card"],
        ["input", "expiry"],
        ["input", "code"],
        ["button", "pay", "confirmation"],
      ],
    },
    {
      title: "confirmation",
      blocks: [
        ["heading", "thanks"],
        ["badge", "confirmed"],
        ["paragraph", "receipt"],
      ],
    },
  ],
  dashboard: [
    {
      title: "overview",
      blocks: [
        ["nav", "dashboard"],
        ["card", "revenue"],
        ["chart", "sales"],
        ["button", "report", "report"],
      ],
    },
    {
      title: "report",
      blocks: [
        ["heading", "report"],
        ["select", "period"],
        ["table", "orders"],
        ["button", "overview", "overview"],
      ],
    },
  ],
  settings: [
    {
      title: "profile",
      blocks: [
        ["heading", "profile"],
        ["avatar", "photo"],
        ["input", "name"],
        ["input", "email"],
        ["button", "security", "security"],
      ],
    },
    {
      title: "security",
      blocks: [
        ["heading", "security"],
        ["toggle", "twoFactor"],
        ["input", "password"],
        ["button", "save", "profile"],
      ],
    },
  ],
} as const satisfies Record<string, readonly Screen[]>;

export type TemplateId = keyof typeof wireframeTemplates;
type TemplateScreen = (typeof wireframeTemplates)[TemplateId][number];
type TextKey = TemplateId | TemplateScreen["title"] | TemplateScreen["blocks"][number][1];

const gap = 16;
const height = (type: WireframeBlock) =>
  ["table", "chart", "list", "image"].includes(type) ? 196 : 92;

/** Insert a self-contained section without adopting other nodes under its footprint. */
export function insertWireframeTemplate(
  project: ProjectDocAccessor,
  boardId: BoardId,
  template: TemplateId,
  center: { x: number; y: number },
  translate: (key: TextKey) => string,
) {
  if (
    !project.boards.at(boardId)?.record("nodes") ||
    !Number.isFinite(center.x) ||
    !Number.isFinite(center.y)
  )
    return;
  const settings = readBreakpointSettings(project);
  const bp = settings.breakpoints.find((item) => item.id === settings.defaultBreakpointId);
  if (!bp) return;
  const screens = wireframeTemplates[template].map((screen) => ({
    id: newId<"NodeId">(),
    key: translate(screen.title),
    title: screen.title,
    blocks: screen.blocks.map(([type, key, target]) => ({ type, text: translate(key), target })),
  }));
  const section = newId<"NodeId">();
  const space = 112;
  const padding = Math.min(24, Math.floor(bp.width / 16));
  const contentWidth = Math.min(bp.width - 2 * padding, template === "login" ? 480 : 960);
  const screenHeight =
    Math.max(
      ...screens.map((screen) =>
        screen.blocks.reduce((sum, block) => sum + height(block.type) + gap, 0),
      ),
    ) + 160;
  const w = screens.length * bp.width + (screens.length - 1) * space + 128;
  const h = screenHeight + 128;
  const x = center.x - w / 2;
  const y = center.y - h / 2;
  const base = { rotation: 0, locked: false };
  const rect = {
    ...base,
    type: "shape",
    shape: "rect",
    ...SHAPE_DEFAULTS.rect,
    strokeWidth: 2,
    radius: 12,
    text: "",
  } as const;
  const links: { from: NodeId; to: NodeId }[] = [];
  transact(project.doc, "user", () => {
    createNode(project, boardId, {
      ...base,
      id: section,
      type: "section",
      role: "wireframe",
      name: translate(template),
      fill: DEFAULT_SECTION_COLOR,
      x,
      y,
      w,
      h,
      wireframe: { target: { breakpointId: bp.id }, pageKind: "screen", brief: "", proposals: [] },
    });
    screens.forEach((screen, index) => {
      const left = x + 64 + index * (bp.width + space);
      const top = y + 64;
      createNode(project, boardId, {
        ...rect,
        id: screen.id,
        parentId: section,
        x: left,
        y: top,
        w: bp.width,
        h: screenHeight,
        screen: { key: screen.key, breakpointId: bp.id },
      });
      const container = newId<"NodeId">();
      const cx = left + (bp.width - contentWidth) / 2;
      createNode(project, boardId, {
        ...rect,
        id: container,
        parentId: screen.id,
        x: cx,
        y: top + 48,
        w: contentWidth,
        h: screenHeight - 80,
        layout: { kind: "column", gap, padding, align: "stretch" },
      });
      let row = top + 48 + padding + 24;
      for (const block of screen.blocks) {
        const id = newId<"NodeId">();
        createNode(project, boardId, {
          ...rect,
          ...SHAPE_DEFAULTS[block.type === "button" ? "ellipse" : "rect"],
          id,
          parentId: container,
          x: cx + padding,
          y: row,
          w: contentWidth - 2 * padding,
          h: height(block.type),
          text: block.text,
          semantic: block.type,
        });
        row += height(block.type) + gap;
        const target = screens.find((item) => item.title === block.target);
        if (target) links.push({ from: id, to: target.id });
      }
    });
    for (const { from, to } of links)
      createConnector(project, boardId, {
        start: { nodeId: from, x: 0, y: 0 },
        end: { nodeId: to, x: 0, y: 0 },
        style: "elbow",
      });
  });
  return section;
}
