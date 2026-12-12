export const ids = {
  board: "board0000001",
  page: "page00000001",
  snapshot: "snap00000001",
  flow: "flow00000001",
  start: "start0000001",
  frame: "frame0000001",
  section: "sect00000001",
  group: "group0000001",
  sticky: "stick0000001",
  text: "text00000001",
  shape: "shape0000001",
  connector: "conn00000001",
  freehand: "free00000001",
  image: "image0000001",
  user: "0b1e6f4e-6f0e-4c2b-8c1c-3f2d1a9b7e55",
  asset: "5f0a4c2e-1d3b-4a6e-9b7c-2e8f1d0a3b44",
  library: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  pageSourceDoc: "3d6f0a8e-2b4c-4e1a-9f7d-6c5b4a3e2d11",
  componentSourceDoc: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
} as const;

export const wireframeMetaFixture = {
  target: { breakpointId: "desktop" },
  pageKind: "screen",
  brief: "Landing page",
  tokenCollections: ["coll00000001"],
  libraries: [ids.library],
  dataset: { name: "Ada" },
  proposals: [
    {
      id: "prop00000001",
      label: "A",
      pages: [{ screenKey: "home", pageId: ids.page }],
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};

const base = { x: 0, y: 0, w: 100, h: 50, rotation: 0, locked: false };

/* Fixtures are plain input data: parsing brands them. */
export const nodeFixtures: Record<string, unknown> = {
  frame: {
    ...base,
    id: ids.frame,
    type: "frame",
    pageId: ids.page,
    snapshotId: null,
    viewport: { breakpointId: "desktop", width: 1280, height: "auto" },
    clip: true,
  },
  section: {
    ...base,
    id: ids.section,
    type: "section",
    fill: "#fff",
    role: "wireframe",
    wireframe: wireframeMetaFixture,
  },
  group: { ...base, id: ids.group, type: "group" },
  sticky: {
    ...base,
    id: ids.sticky,
    type: "sticky",
    text: "note",
    color: "#ff0",
    author: ids.user,
  },
  text: { ...base, id: ids.text, type: "text", text: "hello", fontSize: 16, align: "left" },
  shape: {
    ...base,
    id: ids.shape,
    type: "shape",
    shape: "rect",
    fill: "#eee",
    stroke: "#000",
    strokeWidth: 1,
    semantic: "button",
    layout: { kind: "row", gap: 8 },
    repeat: 3,
    screen: { key: "home", breakpointId: "desktop" },
    component: {
      libraryId: ids.library,
      componentId: "comp00000001",
      attrs: { variant: "primary" },
    },
  },
  connector: {
    ...base,
    id: ids.connector,
    type: "connector",
    start: { nodeId: ids.shape, x: 0, y: 0 },
    end: { x: 10, y: 10 },
    style: "elbow",
    startCap: "none",
    endCap: "arrow",
    stroke: "#000",
    dashed: false,
    trigger: "click",
  },
  freehand: {
    ...base,
    id: ids.freehand,
    type: "freehand",
    points: [0, 0, 1, 1],
    stroke: "#000",
    width: 2,
  },
  image: { ...base, id: ids.image, type: "image", assetId: ids.asset },
};

export const flowFixture = {
  id: ids.flow,
  from: { frameId: ids.frame, vid: "a8f2k1m4" },
  trigger: "click",
  to: { frameId: ids.frame },
  presentation: "navigate",
  animation: "smart",
  durationMs: 300,
  easing: "ease-out",
};

export const pageFixture = {
  id: ids.page,
  name: "Home",
  sourceDocId: ids.pageSourceDoc,
  meta: { tags: [] },
  attachments: [ids.asset],
  datasets: { default: { name: "Ada" } },
  kind: "screen",
  deterministic: true,
};

export const pageSourceFixture = {
  html: "<h1>Hi</h1>",
  css: "h1{color:red}",
  js: "",
  managedCss: "",
};

export const snapshotFixture = {
  id: ids.snapshot,
  pageId: ids.page,
  name: "Open menu",
  actions: [{ t: "click", target: { vid: "a8f2k1m4" } }],
};

export const boardFixture = {
  id: ids.board,
  name: "Main",
  order: 0,
  nodes: { [ids.frame]: nodeFixtures.frame, [ids.sticky]: nodeFixtures.sticky },
  flows: { [ids.flow]: flowFixture },
  startingPoints: { [ids.start]: { id: ids.start, name: "Start", frameId: ids.frame } },
  voting: { active: true, votesPerUser: 3, votes: { [ids.sticky]: { [ids.user]: 2 } } },
  timer: { durationMs: 60000, endsAt: null, startedBy: ids.user },
};

const el = { vid: "a8f2k1m4" };
const el2 = { vid: "b9g3l2n5", fallback: { css: "#x", text: "Go", role: "button", name: "Go" } };

export const actionFixtures: Record<string, unknown> = {
  click: { t: "click", target: el2, button: "right", modifiers: ["shift"], count: 2 },
  hover: { t: "hover", target: el },
  focus: { t: "focus", target: el },
  blur: { t: "blur", target: el },
  type: { t: "type", target: el, text: "hi", replace: true },
  press: { t: "press", key: "Enter", modifiers: ["ctrl"], target: el },
  check: { t: "check", target: el, checked: true },
  select: { t: "select", target: el, values: ["a", "b"] },
  setValue: { t: "setValue", target: el, value: "#fff" },
  upload: { t: "upload", target: el, assetIds: [ids.asset] },
  scroll: { t: "scroll", target: el, x: 0, y: 10, to: "element" },
  drag: { t: "drag", from: el, to: { dx: 5, dy: 6 } },
  submit: { t: "submit", target: el },
  navigate: { t: "navigate", hash: "#a", query: "?b=1" },
  wait: { t: "wait", ms: 100, for: { target: el, state: "visible" } },
  setAttr: { t: "setAttr", target: el, name: "aria-expanded", value: null },
  setClass: { t: "setClass", target: el, add: ["open"], remove: ["closed"] },
  setStorage: { t: "setStorage", area: "local", key: "k", value: "v" },
  eval: { t: "eval", code: "1+1" },
  forceState: { t: "forceState", target: el, states: ["hover", "focus-visible"] },
};

export const anchorFixtures: Record<string, unknown> = {
  board: { kind: "board", boardId: ids.board, x: 10, y: 20 },
  node: { kind: "node", boardId: ids.board, nodeId: ids.shape, rx: 0.5, ry: 0.25 },
  element: {
    kind: "element",
    boardId: ids.board,
    frameId: ids.frame,
    vid: "a8f2k1m4",
    rx: 0.1,
    ry: 0.9,
    fallback: { x: 12, y: 34 },
  },
  area: {
    kind: "area",
    boardId: ids.board,
    frameId: ids.frame,
    rect: { x: 0, y: 0, w: 50, h: 40 },
  },
};

export const importFixtures: Record<string, unknown> = {
  css: { kind: "css", assetId: ids.asset },
  tailwind: { kind: "tailwind", version: "4.1.0", css: "@theme { --color-x: red; }" },
  esm: { kind: "esm", assetId: ids.asset, registers: ["sl-button"] },
  git: {
    kind: "git",
    repo: "https://example.com/r.git",
    ref: "main",
    entry: "src/index.ts",
    build: "vite",
  },
};

export const tokenSetFixture = {
  collections: {
    coll00000001: {
      id: "coll00000001",
      name: "Theme",
      modes: [
        { id: "mode00000001", name: "Light" },
        { id: "mode00000002", name: "Dark" },
      ],
      defaultModeId: "mode00000001",
      variables: {
        var000000001: {
          id: "var000000001",
          name: "color/brand/primary",
          type: "color",
          values: { mode00000001: "#2a5bd7", mode00000002: "#6d93ff" },
          scopes: ["fill", "stroke"],
          cssName: "--brand",
          description: "Primary",
          hiddenFromPublishing: false,
        },
        var000000002: {
          id: "var000000002",
          name: "color/action",
          type: "color",
          values: {
            mode00000001: { alias: "var000000001" },
            mode00000002: { alias: "var000000001" },
          },
        },
        var000000003: {
          id: "var000000003",
          name: "space/md",
          type: "number",
          values: { mode00000001: 16, mode00000002: 16 },
          scopes: ["spacing"],
        },
      },
    },
  },
  textStyles: {
    style0000001: {
      id: "style0000001",
      name: "Body",
      fontFamily: "Inter",
      fontWeight: { var: "var000000003" },
      fontSize: 16,
      lineHeight: "1.5",
      letterSpacing: 0,
      textTransform: "none",
    },
  },
  effectStyles: {
    style0000002: {
      id: "style0000002",
      name: "Card",
      effects: [
        { type: "drop-shadow", x: 0, y: 2, blur: 4, spread: 0, color: { var: "var000000001" } },
        { type: "layer-blur", radius: 8 },
      ],
    },
  },
  gridStyles: {
    style0000003: {
      id: "style0000003",
      name: "12 col",
      columns: 12,
      gutter: 16,
      margin: { var: "var000000003" },
      maxWidth: 1200,
    },
  },
};

export const componentFixture = {
  id: "comp00000001",
  tag: "v-button",
  name: "Button",
  description: "A button",
  category: "Actions",
  props: [
    {
      id: "prop00000001",
      name: "variant",
      type: "enum",
      default: "primary",
      options: ["primary", "ghost"],
    },
  ],
  slots: [{ id: "slot00000001", name: "label", default: "Click" }],
  variants: [{ id: "axis00000001", name: "size", values: ["sm", "md", "lg"] }],
  encapsulation: "light",
  previewSnapshotIds: [ids.snapshot],
};

export const componentSourceFixture = {
  template: '<button><slot name="label"></slot></button>',
  css: "v-button{display:inline-flex}",
  js: "",
};

export const libraryFixture = {
  prefix: "v",
  components: { comp00000001: componentFixture },
  fonts: {},
  iconSets: {
    icons0000001: { id: "icons0000001", name: "Core", icons: { home: ids.asset } },
  },
};

export const projectFixture = {
  meta: {
    schemaVersion: 13,
    settings: {
      breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
      defaultBreakpointId: "desktop",
      visualEditor: { writeTailwind: false },
    },
  },
  boards: { [ids.board]: boardFixture },
  pages: { [ids.page]: pageFixture },
  snapshots: { [ids.snapshot]: snapshotFixture },
  tokens: tokenSetFixture,
  library: libraryFixture,
  imports: { imp000000001: importFixtures.css },
};

export function omit(value: unknown, key: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(([k]) => k !== key),
  );
}
