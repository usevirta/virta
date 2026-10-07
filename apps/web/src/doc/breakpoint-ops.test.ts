import { NodeId, PageId, type FrameNode } from "@virta/schema";
import { afterEach, describe, expect, it } from "vitest";
import {
  addBreakpoint,
  defaultBreakpointOf,
  readBreakpointSettings,
  removeBreakpoint,
  setDefaultBreakpoint,
  updateBreakpoint,
} from "./breakpoint-ops";
import { BOARD, DESKTOP, frame, MOBILE, projectWith, TABLET } from "./node-test-utils";
import { createBoardUndo, type BoardUndo } from "./undo";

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

let undo: BoardUndo | null = null;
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
    undo = createBoardUndo(project);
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
