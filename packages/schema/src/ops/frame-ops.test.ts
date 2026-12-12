import { describe, expect, it } from "vitest";
import { CollectionId, ModeId, NodeId, PageId, DocId, StyleId, addPage } from "../index";
import {
  readFrameNode,
  setFrameBreakpoint,
  setFrameClip,
  setFrameGridOverlay,
  setFrameHeight,
  setFrameModes,
  setFramePage,
  setFrameWidth,
} from "./frame-ops";
import { BOARD, DESKTOP, frame, MOBILE, projectWith, TABLET } from "./node-test-utils";

const ID = NodeId.parse("frame0000001");

function setup(locked = false) {
  const project = projectWith(
    [
      frame("frame0000001", {
        locked,
        w: 1440,
        h: 700,
        snapshotId: null,
        viewport: { breakpointId: "desktop", width: 1440, height: "auto" },
      }),
    ],
    [DESKTOP, { ...TABLET, height: 1024 }, MOBILE],
  );
  addPage(
    project,
    {
      id: PageId.parse("page00000002"),
      name: "Other",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  return project;
}

describe("frame property writes", () => {
  it("a custom width leaves the breakpoint and keeps the height mode", () => {
    const project = setup();
    expect(setFrameWidth(project, BOARD, ID, 900.4)).toBe(true);
    expect(readFrameNode(project, BOARD, ID)).toMatchObject({
      w: 900,
      viewport: { width: 900, height: "auto" },
    });
    expect(readFrameNode(project, BOARD, ID)?.viewport.breakpointId).toBeUndefined();
  });

  it("switches between auto and a fixed height", () => {
    const project = setup();
    expect(setFrameHeight(project, BOARD, ID, 800)).toBe(true);
    expect(readFrameNode(project, BOARD, ID)).toMatchObject({
      h: 800,
      viewport: { breakpointId: "desktop", height: 800 },
    });
    expect(setFrameHeight(project, BOARD, ID, "auto")).toBe(true);
    expect(readFrameNode(project, BOARD, ID)).toMatchObject({
      h: 800,
      viewport: { height: "auto" },
    });
  });

  it("a breakpoint sets the width, and the height when the breakpoint has one", () => {
    const project = setup();
    setFrameBreakpoint(project, BOARD, ID, "mobile");
    expect(readFrameNode(project, BOARD, ID)).toMatchObject({
      w: 390,
      h: 700,
      viewport: { breakpointId: "mobile", width: 390, height: "auto" },
    });
    setFrameBreakpoint(project, BOARD, ID, "tablet");
    expect(readFrameNode(project, BOARD, ID)).toMatchObject({
      w: 768,
      h: 1024,
      viewport: { breakpointId: "tablet", width: 768, height: 1024 },
    });
    expect(setFrameBreakpoint(project, BOARD, ID, "nope")).toBe(false);
  });

  it("changing the page resets the snapshot; unknown pages are refused", () => {
    const project = setup();
    expect(setFramePage(project, BOARD, ID, PageId.parse("page00000002"))).toBe(true);
    expect(readFrameNode(project, BOARD, ID)).toMatchObject({
      pageId: "page00000002",
      snapshotId: null,
    });
    expect(setFramePage(project, BOARD, ID, PageId.parse("missing00000"))).toBe(false);
  });

  it("toggles clip", () => {
    const project = setup();
    expect(setFrameClip(project, BOARD, ID, false)).toBe(true);
    expect(readFrameNode(project, BOARD, ID)?.clip).toBe(false);
  });

  it("writes the forced token modes as a whole and drops the field when all are auto", () => {
    const project = setup();
    const theme = CollectionId.parse("coll00000001");
    const density = CollectionId.parse("coll00000002");
    const dark = ModeId.parse("mode00000002");
    const compact = ModeId.parse("mode00000003");
    expect(setFrameModes(project, BOARD, ID, { [theme]: dark, [density]: compact })).toBe(true);
    expect(readFrameNode(project, BOARD, ID)?.modes).toEqual({ [theme]: dark, [density]: compact });
    // A collection left out (deleted since, or back to auto) is dropped.
    expect(setFrameModes(project, BOARD, ID, { [theme]: dark, [density]: undefined })).toBe(true);
    expect(readFrameNode(project, BOARD, ID)?.modes).toEqual({ [theme]: dark });
    expect(setFrameModes(project, BOARD, ID, {})).toBe(true);
    expect(readFrameNode(project, BOARD, ID)?.modes).toBeUndefined();
    expect(setFrameModes(project, BOARD, NodeId.parse("missing00001"), {})).toBe(false);
  });

  it("shows a grid style as the overlay and hides it, locked frames too", () => {
    const project = setup(true);
    const grid = StyleId.parse("grid00000001");
    expect(setFrameGridOverlay(project, BOARD, ID, grid)).toBe(true);
    expect(readFrameNode(project, BOARD, ID)?.gridOverlay).toBe(grid);
    expect(setFrameGridOverlay(project, BOARD, ID, null)).toBe(true);
    expect(readFrameNode(project, BOARD, ID)?.gridOverlay).toBeUndefined();
    expect(setFrameGridOverlay(project, BOARD, NodeId.parse("missing00001"), grid)).toBe(false);
  });

  it("refuses sizes that are not usable and size changes of locked frames", () => {
    const project = setup();
    expect(setFrameWidth(project, BOARD, ID, 0)).toBe(false);
    expect(setFrameWidth(project, BOARD, ID, Number.NaN)).toBe(false);
    expect(setFrameHeight(project, BOARD, ID, -5)).toBe(false);
    const locked = setup(true);
    expect(setFrameWidth(locked, BOARD, ID, 900)).toBe(false);
    expect(setFrameBreakpoint(locked, BOARD, ID, "mobile")).toBe(false);
    expect(setFrameHeight(locked, BOARD, ID, 500)).toBe(false);
    expect(setFrameClip(locked, BOARD, ID, false)).toBe(true);
  });
});
