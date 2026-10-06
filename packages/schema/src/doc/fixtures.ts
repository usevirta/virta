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
} as const;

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
    wireframe: {},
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
  files: { html: "<h1>Hi</h1>", css: "", js: "" },
  meta: { tags: [] },
  managedCss: "",
  attachments: [ids.asset],
  datasets: { default: { name: "Ada" } },
  kind: "screen",
  deterministic: true,
};

export const snapshotFixture = {
  id: ids.snapshot,
  pageId: ids.page,
  name: "Open menu",
  actions: [{ t: "click" }],
};

export const boardFixture = {
  id: ids.board,
  name: "Main",
  order: 0,
  nodes: { [ids.frame]: nodeFixtures.frame, [ids.sticky]: nodeFixtures.sticky },
  zOrder: [ids.frame, ids.sticky],
  flows: { [ids.flow]: flowFixture },
  startingPoints: { [ids.start]: { id: ids.start, name: "Start", frameId: ids.frame } },
  voting: { active: true, votesPerUser: 3, votes: { [ids.sticky]: { [ids.user]: 2 } } },
  timer: { durationMs: 60000, endsAt: null, startedBy: ids.user },
};

export const projectFixture = {
  meta: {
    schemaVersion: 1,
    settings: {
      breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
      defaultBreakpointId: "desktop",
      visualEditor: { writeTailwind: false },
    },
  },
  boards: { [ids.board]: boardFixture },
  pages: { [ids.page]: pageFixture },
  snapshots: { [ids.snapshot]: snapshotFixture },
  tokens: {},
  library: {},
  imports: {},
};

export function omit(value: unknown, key: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(([k]) => k !== key),
  );
}
