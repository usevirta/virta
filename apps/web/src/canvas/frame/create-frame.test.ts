import { DocId, ForbiddenError, NotFoundError, PageId, type ProjectRole } from "@virta/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateBreakpoint, setDefaultBreakpoint } from "../../doc/breakpoint-ops";
import { BOARD, DESKTOP, MOBILE, projectWith, TABLET } from "../../doc/node-test-utils";
import { createPage, type PageOpsContext } from "../../doc/page-ops";
import { createBoardUndo, type BoardUndo } from "../../doc/undo";
import {
  AUTO_FRAME_HEIGHT,
  createFrameFromPage,
  createFrameWithNewPage,
  frameSizeFor,
} from "./create-frame";
import { readFrameNode } from "./frame-ops";

const PROJECT_ID = "6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10";

let undo: BoardUndo | null = null;
afterEach(() => {
  undo?.destroy();
  undo = null;
});

function setup(role: ProjectRole = "editor") {
  const project = projectWith([], [DESKTOP, TABLET, MOBILE]);
  const create = vi.fn(() => Promise.resolve(DocId.parse(crypto.randomUUID())));
  const context: PageOpsContext = {
    projectId: PROJECT_ID,
    role,
    project,
    api: { create, duplicate: create },
  };
  return { project, context, create };
}

const nodeCount = (project: ReturnType<typeof setup>["project"]) =>
  project.boards.at(BOARD)?.record("nodes")?.ids().length ?? 0;

describe("createFrameFromPage", () => {
  it("creates a frame at the drop point with the default breakpoint", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });

    const frame = createFrameFromPage(project, BOARD, { pageId: page.id, at: { x: 120.4, y: 80 } });

    expect(frame).toMatchObject({
      type: "frame",
      pageId: page.id,
      x: 120,
      y: 80,
      w: 1440,
      snapshotId: null,
      clip: true,
      locked: false,
      viewport: { breakpointId: "desktop", width: 1440, height: "auto" },
    });
    expect(frame.h).toBe(AUTO_FRAME_HEIGHT);
    expect(readFrameNode(project, BOARD, frame.id)).toEqual(frame);
    expect(project.boards.at(BOARD)?.list("zOrder")?.toArray()).toEqual([frame.id]);
  });

  it("follows the default breakpoint of the project, with its height when it has one", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    updateBreakpoint(project, "mobile", { height: 844 });
    setDefaultBreakpoint(project, "mobile");

    const frame = createFrameFromPage(project, BOARD, { pageId: page.id, at: { x: 0, y: 0 } });

    expect(frame).toMatchObject({
      w: 390,
      h: 844,
      viewport: { breakpointId: "mobile", width: 390, height: 844 },
    });
  });

  it("refuses a page that does not exist", () => {
    const { project } = setup();
    expect(() =>
      createFrameFromPage(project, BOARD, {
        pageId: PageId.parse("missing00000"),
        at: { x: 0, y: 0 },
      }),
    ).toThrow(NotFoundError);
    expect(nodeCount(project)).toBe(0);
  });

  it("is one undo step", async () => {
    const { project, context } = setup();
    const page = await createPage(context, { name: "Home" });
    undo = createBoardUndo(project);
    createFrameFromPage(project, BOARD, { pageId: page.id, at: { x: 0, y: 0 } });
    expect(nodeCount(project)).toBe(1);
    undo.undo();
    expect(nodeCount(project)).toBe(0);
    expect(project.pages.has(page.id)).toBe(true);
  });
});

describe("createFrameWithNewPage", () => {
  const rect = { x: 50, y: 60, w: 600.4, h: 400 };

  it("creates an empty page and a frame of the dragged size", async () => {
    const { project, context, create } = setup();

    const { page, frame } = await createFrameWithNewPage(context, BOARD, {
      rect,
      pageName: "Page 1",
    });

    expect(create).toHaveBeenCalledWith(PROJECT_ID);
    expect(project.pages.get(page.id)).toMatchObject({ name: "Page 1", kind: "screen" });
    expect(frame).toMatchObject({
      pageId: page.id,
      x: 50,
      y: 60,
      w: 600,
      h: 400,
      viewport: { width: 600, height: 400 },
    });
    expect(frame.viewport.breakpointId).toBeUndefined();
  });

  it("adds the page and the frame in one transaction: one undo removes both", async () => {
    const { project, context } = setup();
    undo = createBoardUndo(project);

    const { page } = await createFrameWithNewPage(context, BOARD, { rect, pageName: "Page 1" });
    expect(nodeCount(project)).toBe(1);

    undo.undo();
    expect(nodeCount(project)).toBe(0);
    expect(project.pages.has(page.id)).toBe(false);
    expect(undo.canUndo()).toBe(false);

    undo.redo();
    expect(nodeCount(project)).toBe(1);
    expect(project.pages.has(page.id)).toBe(true);
  });

  it("writes nothing without edit rights or when the board is gone", async () => {
    const viewer = setup("viewer");
    await expect(
      createFrameWithNewPage(viewer.context, BOARD, { rect, pageName: "Page 1" }),
    ).rejects.toThrow(ForbiddenError);
    expect(viewer.project.pages.ids()).toHaveLength(0);

    const { context, create } = setup();
    await expect(
      createFrameWithNewPage(context, "board0000999" as typeof BOARD, { rect, pageName: "Page 1" }),
    ).rejects.toThrow(NotFoundError);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("frameSizeFor", () => {
  it("falls back to a desktop width when the project has no breakpoint", () => {
    expect(frameSizeFor(undefined)).toMatchObject({ w: 1440, viewport: { width: 1440 } });
  });
});
