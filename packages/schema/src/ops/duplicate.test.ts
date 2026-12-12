import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addPage,
  DocId,
  ForbiddenError,
  NodeId,
  NotFoundError,
  PageId,
  SnapshotId,
  type FrameNode,
  type ProjectDocAccessor,
} from "../index";
import {
  duplicateStateFrame,
  saveRecordedState,
  duplicateFrameAsBreakpoints,
  duplicateFramePage,
  FRAME_GAP,
} from "./duplicate";
import { readFrameNode } from "./frame-ops";
import { BOARD, DESKTOP, frame, group, MOBILE, projectWith, TABLET } from "./node-test-utils";
import { testUndo, type TestUndo } from "./node-test-utils";
import { type PageOpsContext } from "./page-ops";

const PAGE = PageId.parse("page00000001");
const SOURCE = NodeId.parse("frame0000001");

const desktopFrame = (patch: Partial<FrameNode> = {}) =>
  frame("frame0000001", {
    pageId: PAGE,
    x: 100,
    y: 50,
    w: 1440,
    h: 900,
    viewport: { breakpointId: "desktop", width: 1440, height: "auto" },
    ...patch,
  });

function frames(project: ProjectDocAccessor): FrameNode[] {
  const nodes = project.boards.at(BOARD)?.record("nodes");
  return (nodes?.ids() ?? []).flatMap((id) => readFrameNode(project, BOARD, id) ?? []);
}

const overlap = (a: FrameNode, b: FrameNode) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function expectNoOverlaps(list: FrameNode[]) {
  for (const [i, a] of list.entries()) {
    for (const b of list.slice(i + 1)) expect(overlap(a, b), `${a.id} ${b.id}`).toBe(false);
  }
}

let undo: TestUndo | null = null;
afterEach(() => {
  undo?.destroy();
  undo = null;
});

function withPage(project: ProjectDocAccessor) {
  addPage(
    project,
    {
      id: PAGE,
      name: "Home",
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

describe("duplicateFrameAsBreakpoints", () => {
  it("adds one frame per other breakpoint, side by side, with the right widths", () => {
    const project = projectWith([desktopFrame()], [DESKTOP, TABLET, MOBILE]);

    const created = duplicateFrameAsBreakpoints(project, BOARD, SOURCE);

    expect(created).toHaveLength(2);
    expect(created.map((f) => [f.viewport.breakpointId, f.w, f.viewport.width])).toEqual([
      ["tablet", 768, 768],
      ["mobile", 390, 390],
    ]);
    // Right of the source, on its top edge, FRAME_GAP apart, in breakpoint order.
    expect(created[0]).toMatchObject({ x: 100 + 1440 + FRAME_GAP, y: 50, pageId: PAGE });
    expect(created[1]?.x).toBe((created[0]?.x ?? 0) + 768 + FRAME_GAP);
    expect(frames(project)).toHaveLength(3);
    expectNoOverlaps(frames(project));
    expect(new Set(frames(project).map((f) => f.id)).size).toBe(3);
  });

  it("keeps the page, the snapshot and the other frame properties", () => {
    const snapshotId = SnapshotId.parse("snap00000001");
    const project = projectWith(
      [desktopFrame({ snapshotId, clip: false, name: "Landing", locked: true, rotation: 20 })],
      [DESKTOP, TABLET],
    );
    const [copy] = duplicateFrameAsBreakpoints(project, BOARD, SOURCE);
    expect(copy).toMatchObject({
      pageId: PAGE,
      snapshotId,
      clip: false,
      name: "Landing",
      locked: false,
      rotation: 0,
      h: 900,
      viewport: { breakpointId: "tablet", width: 768, height: "auto" },
    });
  });

  it("uses the height of a breakpoint that has one and keeps a fixed source height otherwise", () => {
    const project = projectWith(
      [desktopFrame({ h: 700, viewport: { breakpointId: "desktop", width: 1440, height: 700 } })],
      [DESKTOP, { ...TABLET, height: 1024 }, MOBILE],
    );
    const [tablet, mobile] = duplicateFrameAsBreakpoints(project, BOARD, SOURCE);
    expect(tablet).toMatchObject({ h: 1024, viewport: { height: 1024 } });
    expect(mobile).toMatchObject({ h: 700, viewport: { height: 700 } });
  });

  it("skips the breakpoints already shown next to the frame", () => {
    const project = projectWith(
      [
        desktopFrame(),
        frame("frame0000002", {
          pageId: PAGE,
          x: 1800,
          y: 50,
          w: 768,
          h: 900,
          viewport: { breakpointId: "tablet", width: 768, height: "auto" },
        }),
      ],
      [DESKTOP, TABLET, MOBILE],
    );
    const created = duplicateFrameAsBreakpoints(project, BOARD, SOURCE);
    expect(created.map((f) => f.viewport.breakpointId)).toEqual(["mobile"]);
    expect(created[0]?.x).toBe(1800 + 768 + FRAME_GAP);
    expectNoOverlaps(frames(project));

    expect(duplicateFrameAsBreakpoints(project, BOARD, SOURCE)).toEqual([]);
    expect(frames(project)).toHaveLength(3);
  });

  it("counts a frame of the same breakpoint on another row or page as not shown", () => {
    const project = projectWith(
      [
        desktopFrame(),
        frame("frame0000002", {
          pageId: PAGE,
          x: 1800,
          y: 3000,
          w: 768,
          h: 900,
          viewport: { breakpointId: "tablet", width: 768, height: "auto" },
        }),
        frame("frame0000003", {
          pageId: PageId.parse("page00000002"),
          x: 1800,
          y: 50,
          w: 390,
          h: 900,
          viewport: { breakpointId: "mobile", width: 390, height: "auto" },
        }),
      ],
      [DESKTOP, TABLET, MOBILE],
    );
    const created = duplicateFrameAsBreakpoints(project, BOARD, SOURCE);
    expect(created.map((f) => f.viewport.breakpointId)).toEqual(["tablet", "mobile"]);
    expectNoOverlaps(frames(project));
  });

  it("creates every breakpoint for a frame with a custom width", () => {
    const project = projectWith(
      [desktopFrame({ viewport: { width: 1000, height: "auto" }, w: 1000 })],
      [DESKTOP, TABLET, MOBILE],
    );
    expect(duplicateFrameAsBreakpoints(project, BOARD, SOURCE)).toHaveLength(3);
  });

  it("moves past nodes that are in the way", () => {
    // A group spans its members: the blocker is a group around one tall node.
    const blocker = { ...group("group0000001"), x: 1700, y: 0, w: 300, h: 2000 };
    const member = {
      ...blocker,
      id: NodeId.parse("sticky000001"),
      type: "sticky" as const,
      text: "",
      color: "yellow",
      parentId: blocker.id,
    };
    const project = projectWith([desktopFrame(), blocker, member], [DESKTOP, TABLET, MOBILE]);
    const created = duplicateFrameAsBreakpoints(project, BOARD, SOURCE);
    expect(created.every((f) => f.x >= 2000 + FRAME_GAP)).toBe(true);
    expectNoOverlaps(frames(project));
  });

  it("is one undo step and ignores nodes that are not frames", () => {
    const project = projectWith([desktopFrame(), group("group0000001")], [DESKTOP, TABLET, MOBILE]);
    undo = testUndo(project);
    duplicateFrameAsBreakpoints(project, BOARD, SOURCE);
    expect(frames(project)).toHaveLength(3);
    undo.undo();
    expect(frames(project)).toHaveLength(1);
    expect(duplicateFrameAsBreakpoints(project, BOARD, NodeId.parse("group0000001"))).toEqual([]);
  });
});

describe("duplicateFramePage", () => {
  function setup(role: "editor" | "viewer" = "editor") {
    const project = withPage(
      projectWith([desktopFrame({ name: "Landing" })], [DESKTOP, TABLET, MOBILE]),
    );
    const duplicate = vi.fn(() => Promise.resolve(DocId.parse(crypto.randomUUID())));
    const context: PageOpsContext = {
      projectId: "6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10",
      role,
      project,
      api: { create: duplicate, duplicate },
    };
    return { project, context, duplicate };
  }

  it("forks the page and adds a frame that points to the new page next to the original", async () => {
    const { project, context, duplicate } = setup();

    const { page, frame: copy } = await duplicateFramePage(context, BOARD, SOURCE, "Home copy");

    expect(duplicate).toHaveBeenCalledOnce();
    expect(page.id).not.toBe(PAGE);
    expect(project.pages.get(page.id)).toMatchObject({ name: "Home copy" });
    expect(copy).toMatchObject({
      pageId: page.id,
      snapshotId: null,
      x: 100 + 1440 + FRAME_GAP,
      y: 50,
      w: 1440,
      h: 900,
      viewport: { breakpointId: "desktop", width: 1440, height: "auto" },
    });
    expect(copy.name).toBeUndefined();
    expect(readFrameNode(project, BOARD, copy.id)?.pageId).toBe(page.id);
    expect(frames(project)).toHaveLength(2);
    expectNoOverlaps(frames(project));
  });

  it("is one undo step: the fork and its frame go together", async () => {
    const { project, context } = setup();
    undo = testUndo(project);
    const { page } = await duplicateFramePage(context, BOARD, SOURCE, "Home copy");
    undo.undo();
    expect(frames(project)).toHaveLength(1);
    expect(project.pages.has(page.id)).toBe(false);
  });

  it("refuses a missing frame and a viewer without writing anything", async () => {
    const { project, context, duplicate } = setup();
    await expect(
      duplicateFramePage(context, BOARD, NodeId.parse("missing00000"), "x"),
    ).rejects.toThrow(NotFoundError);
    expect(duplicate).not.toHaveBeenCalled();

    const viewer = setup("viewer");
    await expect(duplicateFramePage(viewer.context, BOARD, SOURCE, "x")).rejects.toThrow(
      ForbiddenError,
    );
    expect(project.pages.ids()).toHaveLength(1);
  });
});

it("saves the recorded actions on an adjacent frame and leaves the source on default", () => {
  const project = withPage(projectWith([desktopFrame()]));
  const actions = [{ t: "wait", ms: 200 }];
  const id = saveRecordedState(project, BOARD, SOURCE, PAGE, "Checkout", actions, false);
  expect(id).toBeTruthy();
  const copy = readFrameNode(project, BOARD, id!);
  expect(copy).toMatchObject({ pageId: PAGE, x: 1540 + FRAME_GAP, y: 50 });
  expect(project.snapshots.get(copy!.snapshotId!)).toMatchObject({ actions, name: "Checkout" });
  expect(readFrameNode(project, BOARD, SOURCE)?.snapshotId).toBeNull();
});

it("links an already duplicated frame without creating another sibling", () => {
  const project = withPage(projectWith([desktopFrame()]));
  const copy = duplicateStateFrame(project, BOARD, SOURCE)!;
  const seed = SnapshotId.parse("snap00000001");
  expect(
    saveRecordedState(project, BOARD, copy.id, PAGE, "Checked", [{ t: "wait", ms: 1 }], true, seed),
  ).toBe(copy.id);
  expect(frames(project)).toHaveLength(2);
  expect(readFrameNode(project, BOARD, copy.id)?.snapshotId).toBe(seed);
});
