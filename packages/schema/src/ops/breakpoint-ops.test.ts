import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  FALLBACK_BREAKPOINT,
  NodeId,
  PageId,
  projectDoc,
  projectDocToJSON,
  type FrameNode,
} from "../index";
import {
  addBreakpoint,
  defaultBreakpointOf,
  readBreakpointSettings,
  removeBreakpoint,
  setDefaultBreakpoint,
  updateBreakpoint,
} from "./breakpoint-ops";
import { BOARD, DESKTOP, frame, MOBILE, projectWith, TABLET } from "./node-test-utils";
import { testUndo, type TestUndo } from "./node-test-utils";

const id = (value: string) => NodeId.parse(value);

function bound(nodeId: string, breakpointId: string, width: number): FrameNode {
  return frame(nodeId, {
    pageId: PageId.parse("page00000001"),
    w: width,
    viewport: { breakpointId, width, height: "auto" },
  });
}

function setup() {
  return projectWith(
    [
      bound("frame0000001", "desktop", 1440),
      bound("frame0000002", "tablet", 768),
      bound("frame0000003", "tablet", 768),
      frame("frame0000004", { w: 768, viewport: { width: 768, height: 300 } }),
    ],
    [DESKTOP, TABLET, MOBILE],
  );
}

const node = (project: ReturnType<typeof setup>, nodeId: string) =>
  project.boards.at(BOARD)?.record("nodes")?.get(id(nodeId));

let undo: TestUndo | null = null;
afterEach(() => {
  undo?.destroy();
  undo = null;
});

describe("updateBreakpoint", () => {
  it("rewrites the width of every frame bound to the breakpoint, and only those", () => {
    const project = setup();
    expect(updateBreakpoint(project, "tablet", { width: 820 })).toEqual({ ok: true });

    expect(readBreakpointSettings(project).breakpoints.find((b) => b.id === "tablet")?.width).toBe(
      820,
    );
    expect(node(project, "frame0000002")).toMatchObject({
      w: 820,
      viewport: { breakpointId: "tablet", width: 820, height: "auto" },
    });
    expect(node(project, "frame0000003")).toMatchObject({ w: 820 });
    expect(node(project, "frame0000001")).toMatchObject({ w: 1440 });
    expect(node(project, "frame0000004")).toMatchObject({ w: 768, viewport: { width: 768 } });
  });

  it("is one undo step covering the setting and the frames", () => {
    const project = setup();
    undo = testUndo(project);
    updateBreakpoint(project, "tablet", { width: 820 });

    expect(undo.undo()).toBe(true);
    expect(readBreakpointSettings(project).breakpoints.find((b) => b.id === "tablet")?.width).toBe(
      768,
    );
    expect(node(project, "frame0000002")).toMatchObject({ w: 768, viewport: { width: 768 } });
    expect(undo.canUndo()).toBe(false);
  });

  it("renames, sets and clears the optional height without touching frames", () => {
    const project = setup();
    expect(updateBreakpoint(project, "mobile", { name: " Phone ", height: 844 }).ok).toBe(true);
    expect(readBreakpointSettings(project).breakpoints[2]).toEqual({
      id: "mobile",
      name: "Phone",
      width: 390,
      height: 844,
    });
    updateBreakpoint(project, "mobile", { height: null });
    expect(readBreakpointSettings(project).breakpoints[2]).toEqual({
      id: "mobile",
      name: "Phone",
      width: 390,
    });
  });

  it("refuses invalid values and leaves everything as it was", () => {
    const project = setup();
    expect(updateBreakpoint(project, "tablet", { name: "  " })).toEqual({
      ok: false,
      error: "name_empty",
    });
    expect(updateBreakpoint(project, "tablet", { name: "desktop" })).toEqual({
      ok: false,
      error: "name_taken",
    });
    expect(updateBreakpoint(project, "tablet", { width: 100 })).toEqual({
      ok: false,
      error: "width_range",
    });
    expect(updateBreakpoint(project, "tablet", { width: 800.5 }).ok).toBe(false);
    expect(updateBreakpoint(project, "tablet", { height: 50 })).toEqual({
      ok: false,
      error: "height_range",
    });
    expect(updateBreakpoint(project, "nope", { width: 800 })).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(node(project, "frame0000002")).toMatchObject({ w: 768 });
  });
});

describe("addBreakpoint, setDefaultBreakpoint, removeBreakpoint", () => {
  it("adds a breakpoint at the end with a fresh id", () => {
    const project = setup();
    const result = addBreakpoint(project, { name: "Wide", width: 1920 });
    expect(result.ok).toBe(true);
    const list = readBreakpointSettings(project).breakpoints;
    expect(list).toHaveLength(4);
    expect(list[3]).toMatchObject({ name: "Wide", width: 1920, id: result.id });
    expect(addBreakpoint(project, { name: "wide", width: 1000 })).toEqual({
      ok: false,
      error: "name_taken",
    });
  });

  it("switches the default; new frames read it through defaultBreakpointOf", () => {
    const project = setup();
    expect(defaultBreakpointOf(readBreakpointSettings(project))?.id).toBe("desktop");
    expect(setDefaultBreakpoint(project, "mobile")).toEqual({ ok: true });
    expect(defaultBreakpointOf(readBreakpointSettings(project))?.id).toBe("mobile");
    expect(setDefaultBreakpoint(project, "nope")).toEqual({ ok: false, error: "not_found" });
  });

  it("removes a breakpoint, turning its frames into custom ones with the same width", () => {
    const project = setup();
    expect(removeBreakpoint(project, "tablet")).toEqual({ ok: true });
    expect(readBreakpointSettings(project).breakpoints.map((b) => b.id)).toEqual([
      "desktop",
      "mobile",
    ]);
    const viewport = (node(project, "frame0000002") as FrameNode).viewport;
    expect(viewport).toEqual({ width: 768, height: "auto" });
  });

  it("refuses to remove the default or the last breakpoint", () => {
    const project = setup();
    expect(removeBreakpoint(project, "desktop")).toEqual({ ok: false, error: "is_default" });
    const single = projectWith([]);
    expect(removeBreakpoint(single, "desktop")).toEqual({ ok: false, error: "last" });
  });
});

/** Stored entries (shared maps or plain values) of the breakpoint list, as JSON. */
function storedEntries(project: ReturnType<typeof setup>): { id: string }[] {
  return project.meta.object("settings")?.objects("breakpoints")?.toArray() ?? [];
}

/**
 * Two disconnected peers starting from the same state: `edit` runs on each, then their updates
 * are merged into two fresh copies of the base state in both orders.
 */
function concurrently(
  editA: (project: ReturnType<typeof setup>) => void,
  editB: (project: ReturnType<typeof setup>) => void,
  base = setup(),
  clients?: { a: number; b: number },
) {
  const start = Y.encodeStateAsUpdate(base.doc);
  const peer = () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, start);
    return projectDoc(doc);
  };
  const a = peer();
  const b = peer();
  if (clients) {
    a.doc.clientID = clients.a;
    b.doc.clientID = clients.b;
  }
  editA(a);
  editB(b);
  const updateA = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(base.doc));
  const updateB = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(base.doc));
  const abDoc = peer();
  Y.applyUpdate(abDoc.doc, updateA);
  Y.applyUpdate(abDoc.doc, updateB);
  const baDoc = peer();
  Y.applyUpdate(baDoc.doc, updateB);
  Y.applyUpdate(baDoc.doc, updateA);
  expect(projectDocToJSON(abDoc.doc)).toEqual(projectDocToJSON(baDoc.doc));
  return [abDoc, baDoc] as const;
}

/** The document reader repairs the settings like the operations reader, before any write. */
function expectReadersAgree(project: ReturnType<typeof setup>) {
  const { breakpoints, defaultBreakpointId } = projectDocToJSON(project.doc).meta.settings;
  expect({ breakpoints, defaultBreakpointId }).toEqual(readBreakpointSettings(project));
}

const tabletOf = (project: ReturnType<typeof setup>) =>
  readBreakpointSettings(project).breakpoints.find((entry) => entry.id === "tablet");

describe("concurrent breakpoint edits", () => {
  it("merges edits of different fields of one breakpoint into one entry", () => {
    for (const merged of concurrently(
      (a) => updateBreakpoint(a, "tablet", { name: "Pad" }),
      (b) => updateBreakpoint(b, "tablet", { width: 820, height: 1180 }),
    )) {
      expect(storedEntries(merged).filter((entry) => entry.id === "tablet")).toHaveLength(1);
      expect(tabletOf(merged)).toEqual({ id: "tablet", name: "Pad", width: 820, height: 1180 });
      expect(node(merged, "frame0000002")).toMatchObject({ w: 820, viewport: { width: 820 } });
    }
  });

  it("keeps one entry and one winner when both peers edit the same field", () => {
    const [ab, ba] = concurrently(
      (a) => updateBreakpoint(a, "tablet", { width: 800 }),
      (b) => updateBreakpoint(b, "tablet", { width: 900 }),
    );
    for (const merged of [ab, ba]) {
      expect(storedEntries(merged).filter((entry) => entry.id === "tablet")).toHaveLength(1);
      expect(readBreakpointSettings(merged).breakpoints).toHaveLength(3);
    }
    const width = tabletOf(ab)?.width;
    expect([800, 900]).toContain(width);
    expect(tabletOf(ba)?.width).toBe(width);
    expect(node(ab, "frame0000002")).toMatchObject({ w: width, viewport: { width } });
  });

  it("does not bring back a breakpoint removed while another peer edits it", () => {
    for (const merged of concurrently(
      (a) => removeBreakpoint(a, "tablet"),
      (b) => updateBreakpoint(b, "tablet", { width: 820, name: "Pad" }),
    )) {
      expect(storedEntries(merged).map((entry) => entry.id)).toEqual(["desktop", "mobile"]);
      expect(readBreakpointSettings(merged).breakpoints.map((entry) => entry.id)).toEqual([
        "desktop",
        "mobile",
      ]);
    }
  });

  it("keeps frame binding, width and viewport consistent when a removal meets a width edit", () => {
    // Concurrent writes of one map key are won by the peer with the higher client id.
    const cases = [
      { clients: { a: 2, b: 1 }, width: 768, bound: false },
      { clients: { a: 1, b: 2 }, width: 820, bound: true },
    ];
    for (const { clients, width, bound } of cases) {
      for (const merged of concurrently(
        (a) => removeBreakpoint(a, "tablet"),
        (b) => updateBreakpoint(b, "tablet", { width: 820 }),
        setup(),
        clients,
      )) {
        const frameNode = node(merged, "frame0000002") as FrameNode;
        expect(frameNode.w).toBe(width);
        expect(frameNode.viewport.width).toBe(width);
        expect(frameNode.viewport.breakpointId).toBe(bound ? "tablet" : undefined);
        expect(tabletOf(merged)).toBeUndefined();

        expect(updateBreakpoint(merged, "mobile", { name: "Phone" }).ok).toBe(true);
        expect(node(merged, "frame0000002")).toEqual({
          ...frameNode,
          viewport: { width, height: "auto" },
        });
      }
    }
  });

  it("repairs a default removed concurrently and persists it on the next write", () => {
    for (const merged of concurrently(
      (a) => setDefaultBreakpoint(a, "tablet"),
      (b) => removeBreakpoint(b, "tablet"),
    )) {
      expect(readBreakpointSettings(merged).defaultBreakpointId).toBe("desktop");
      expect(merged.meta.object("settings")?.get("defaultBreakpointId")).toBe("tablet");
      expectReadersAgree(merged);
      expect(removeBreakpoint(merged, "desktop")).toEqual({ ok: false, error: "is_default" });
      expect(updateBreakpoint(merged, "mobile", { name: "Phone" }).ok).toBe(true);
      expect(merged.meta.object("settings")?.get("defaultBreakpointId")).toBe("desktop");
    }
  });

  it("falls back to the default breakpoint when concurrent removals leave none", () => {
    for (const merged of concurrently(
      (a) => {
        setDefaultBreakpoint(a, "mobile");
        removeBreakpoint(a, "desktop");
        removeBreakpoint(a, "tablet");
      },
      (b) => removeBreakpoint(b, "mobile"),
    )) {
      expect(storedEntries(merged)).toEqual([]);
      expect(readBreakpointSettings(merged)).toEqual({
        breakpoints: [FALLBACK_BREAKPOINT],
        defaultBreakpointId: FALLBACK_BREAKPOINT.id,
      });
      expectReadersAgree(merged);
      const added = addBreakpoint(merged, { name: "Wide", width: 1920 });
      expect(readBreakpointSettings(merged).breakpoints.map((entry) => entry.id)).toEqual([
        FALLBACK_BREAKPOINT.id,
        added.id,
      ]);
      expect(storedEntries(merged).map((entry) => entry.id)).toEqual([
        FALLBACK_BREAKPOINT.id,
        added.id,
      ]);
      expect(merged.meta.object("settings")?.get("defaultBreakpointId")).toBe("desktop");
    }
  });

  it("keeps both breakpoints added concurrently, in the same order on every peer", () => {
    const [ab, ba] = concurrently(
      (a) => addBreakpoint(a, { name: "Wide", width: 1920 }),
      (b) => addBreakpoint(b, { name: "Watch", width: 200 }),
    );
    const names = readBreakpointSettings(ab).breakpoints.map((entry) => entry.name);
    expect(names).toHaveLength(5);
    expect(names.slice(0, 3)).toEqual(["Desktop", "Tablet", "Mobile"]);
    expect(readBreakpointSettings(ba).breakpoints.map((entry) => entry.name)).toEqual(names);
  });
});

describe("breakpoint storage", () => {
  it("stores each breakpoint as a shared map edited field by field", () => {
    const project = setup();
    const list = project.meta.object("settings")?.objects("breakpoints");
    const tablet = list?.y.get(1);
    expect(tablet).toBeInstanceOf(Y.Map);
    updateBreakpoint(project, "tablet", { name: "Pad", width: 820 });
    expect(list?.y.get(1)).toBe(tablet);
    expect(list?.get(1)).toEqual({ id: "tablet", name: "Pad", width: 820 });
  });

  it("orders breakpoints by their order field, then by stored position", () => {
    const project = setup();
    const list = project.meta.object("settings")?.objects("breakpoints");
    const added = addBreakpoint(project, { name: "Wide", width: 1920 });
    expect(list?.get(3)).toMatchObject({ id: added.id, order: 3 });
    (list?.y.get(3) as Y.Map<unknown>).set("order", -1);
    const ids = [added.id, "desktop", "tablet", "mobile"];
    expect(readBreakpointSettings(project).breakpoints.map((entry) => entry.id)).toEqual(ids);
    expect(projectDocToJSON(project.doc).meta.settings.breakpoints.map((b) => b.id)).toEqual(ids);
    expect(readBreakpointSettings(project).breakpoints[0]).not.toHaveProperty("order");
  });

  it("reads the older plain layout, keeps the first of duplicate ids and repairs it on write", () => {
    const project = setup();
    const settings = project.meta.object("settings")!;
    const legacy = new Y.Array<unknown>();
    legacy.push([
      { id: "desktop", name: "Desktop", width: 1440 },
      { id: "tablet", name: "Tablet", width: 800 },
      { id: "mobile", name: "Mobile", width: 390 },
      { id: "tablet", name: "Tablet", width: 900 },
    ]);
    settings.y.set("breakpoints", legacy);

    expect(readBreakpointSettings(project).breakpoints).toEqual([
      { id: "desktop", name: "Desktop", width: 1440 },
      { id: "tablet", name: "Tablet", width: 800 },
      { id: "mobile", name: "Mobile", width: 390 },
    ]);
    expect(projectDocToJSON(project.doc).meta.settings.breakpoints).toHaveLength(3);

    expect(updateBreakpoint(project, "tablet", { name: "Pad" })).toEqual({ ok: true });
    expect(legacy.toArray().every((entry) => entry instanceof Y.Map)).toBe(true);
    expect(legacy.toJSON()).toEqual([
      { id: "desktop", name: "Desktop", width: 1440 },
      { id: "tablet", name: "Pad", width: 800 },
      { id: "mobile", name: "Mobile", width: 390 },
    ]);
  });
});
