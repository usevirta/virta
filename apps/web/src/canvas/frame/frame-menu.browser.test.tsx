import { addPage, DocId, NodeId, PageId, type ProjectDocAccessor } from "@virta/schema";
import { type PageOpsContext } from "@virta/schema/ops";
import { createSnapshot, readFrameNode } from "@virta/schema/ops";
import { BOARD, DESKTOP, frame, MOBILE, projectWith, TABLET } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { createSelectionStore, type SelectionStore } from "../selection/selection-store";
import { SelectionLayer } from "../selection/SelectionLayer";
import { Viewport } from "../Viewport";
import { createFrameModeStore, type FrameModeStore } from "./frame-mode";
import { useFrameMenu } from "./use-frame-menu";

// The editor is laid out for phones below 700 px wide.
beforeEach(async () => {
  await page.viewport(1440, 900);
});

const PAGE = PageId.parse("page00000001");
const FIRST = NodeId.parse("frame0000001");
const SECOND = NodeId.parse("frame0000002");

function Editor({
  project,
  selection,
  pageOps,
  recording,
  comment,
  openExport,
  readOnly,
}: {
  project: ProjectDocAccessor;
  selection: SelectionStore;
  pageOps: PageOpsContext;
  recording?: FrameModeStore;
  comment: () => void;
  openExport: () => void;
  readOnly: boolean;
}) {
  const onContextMenu = useFrameMenu({
    project,
    boardId: BOARD,
    selection,
    pageOps,
    readOnly,
    recordFrame: recording?.record,
    comment,
    openExport,
  });
  return (
    <Shell
      aria-label="Project editor"
      workspace={{ name: "Acme", href: "/w/acme" }}
      projectName="Checkout"
      boards={[{ id: "b1", name: "Board 1" }]}
      boardId="b1"
    >
      <Viewport
        camera={createCameraStore({ x: 0, y: 0, zoom: 1 })}
        overlay={
          <SelectionLayer
            project={project}
            boardId={BOARD}
            store={selection}
            readOnly={readOnly}
            onContextMenu={onContextMenu}
          />
        }
      />
    </Shell>
  );
}

async function setup(
  options: {
    role?: PageOpsContext["role"];
    mode?: "classic" | "focus";
    readOnly?: boolean;
    recording?: FrameModeStore;
  } = {},
) {
  const project = projectWith(
    [
      frame("frame0000001", {
        pageId: PAGE,
        x: 100,
        y: 100,
        w: 400,
        h: 300,
        viewport: { breakpointId: "desktop", width: 400, height: 300 },
      }),
      frame("frame0000002", { pageId: PAGE, x: 100, y: 800, w: 400, h: 300 }),
    ],
    [DESKTOP, TABLET, MOBILE],
  );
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
  const copy = () => Promise.resolve(DocId.parse(crypto.randomUUID()));
  const pageOps: PageOpsContext = {
    projectId: "6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10",
    role: options.role ?? "editor",
    project,
    api: { create: copy, duplicate: copy },
  };
  const selection = createSelectionStore();
  const comment = vi.fn(),
    openExport = vi.fn();
  await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: options.mode ?? "classic", theme: "light" }}>
          <MemoryRouter>
            <Editor
              project={project}
              selection={selection}
              recording={options.recording}
              comment={comment}
              openExport={openExport}
              pageOps={pageOps}
              readOnly={options.readOnly ?? false}
            />
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  await expect.poll(() => document.querySelector(".sel")).not.toBeNull();
  return { project, selection, comment, openExport };
}

const frames = (project: ProjectDocAccessor) =>
  (project.boards.at(BOARD)?.record("nodes")?.ids() ?? []).flatMap(
    (id) => readFrameNode(project, BOARD, id) ?? [],
  );

/** Right-click at a point relative to the canvas top-left corner. */
function rightClick(at: { x: number; y: number }) {
  const surface = document.querySelector(".sel");
  if (!surface) throw new Error("No selection surface");
  const origin = surface.getBoundingClientRect();
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: origin.left + at.x,
    clientY: origin.top + at.y,
  });
  surface.dispatchEvent(event);
  return event;
}

describe("frame context menu", () => {
  it("opens on a frame in Classic, selecting it, with the frame actions", async () => {
    const { selection } = await setup();
    const event = rightClick({ x: 200, y: 200 });

    expect(event.defaultPrevented).toBe(true);
    expect(selection.getSnapshot()).toEqual([FIRST]);
    const menu = page.getByRole("menu", { name: "Board actions" });
    await expect
      .element(menu.getByRole("menuitem", { name: "Duplicate as breakpoint" }))
      .toBeVisible();
    for (const name of ["Comment here", "Inspect", "Export frame…", "Copy link to frame"]) {
      await expect.element(menu.getByRole("menuitem", { name })).toBeVisible();
    }
    await expect.element(menu.getByRole("menuitem", { name: "Duplicate page" })).toBeVisible();
    await expect.element(menu.getByRole("menuitem", { name: /Delete/ })).toBeVisible();
  });

  it("opens board actions on empty canvas", async () => {
    await setup();
    const event = rightClick({ x: 900, y: 700 });
    expect(event.defaultPrevented).toBe(true);
    await expect.element(page.getByRole("menuitem", { name: "Add sticky here" })).toBeVisible();
  });

  it("switches the frame to a project breakpoint", async () => {
    const { project } = await setup();
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Breakpoint", exact: true }).click();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Desktop 1440" }))
      .toHaveAttribute("aria-checked", "true");
    await page.getByRole("menuitemcheckbox", { name: "Tablet 768" }).click();
    await expect
      .poll(() => readFrameNode(project, BOARD, FIRST)?.viewport.breakpointId)
      .toBe("tablet");
  });

  it("duplicates as breakpoint: one extra frame per missing breakpoint, selected", async () => {
    const { project, selection } = await setup();
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Duplicate as breakpoint" }).click();

    await expect.poll(() => frames(project)).toHaveLength(4);
    const added = frames(project).filter((f) => f.id !== FIRST && f.y === 100 && f.x > 500);
    expect(added.map((f) => f.w).sort()).toEqual([390, 768]);
    expect(selection.getSnapshot()).toHaveLength(2);
    await expect.element(page.getByText("Added 2 breakpoint frames")).toBeVisible();
  });

  it("duplicates the page: the new frame points to the fork", async () => {
    const { project, selection } = await setup();
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Duplicate page" }).click();

    await expect.poll(() => project.pages.ids()).toHaveLength(2);
    const fork = project.pages.ids().find((id) => id !== PAGE);
    const copy = frames(project).find((f) => f.pageId === fork);
    expect(copy).toMatchObject({ x: 660, y: 100, w: 400 });
    expect(selection.getSnapshot()).toEqual([copy?.id]);
    expect(project.pages.get(fork as never)).toMatchObject({ name: "Home copy" });
  });

  it("removes the adjacent recording frame on discard", async () => {
    const recording = createFrameModeStore();
    const { project } = await setup({ recording });
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Duplicate as state" }).click();
    expect(frames(project)).toHaveLength(3);
    const copy = recording.getSnapshot().frameId;
    expect(copy).toBeTruthy();
    expect(readFrameNode(project, BOARD, copy!)).toMatchObject({ x: 660, y: 100 });
    recording.exit();
    expect(frames(project).map((f) => f.id)).toEqual(expect.arrayContaining([FIRST, SECOND]));
    expect(readFrameNode(project, BOARD, copy!)).toBeNull();
    expect(project.snapshots.ids()).toHaveLength(0);
  });

  it("copies a project link to the clicked frame", async () => {
    await setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    try {
      rightClick({ x: 200, y: 200 });
      await page.getByRole("menuitem", { name: "Copy link to frame" }).click();
      expect(write).toHaveBeenCalledWith(
        `${location.origin}/p/6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10?board=${BOARD}&frame=${FIRST}`,
      );
    } finally {
      write.mockRestore();
    }
  });

  it("lets a viewer open export and comment without editing", async () => {
    const { openExport, comment } = await setup({ role: "viewer", readOnly: true });
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Export frame…" }).click();
    expect(openExport).toHaveBeenCalledOnce();
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Comment here" }).click();
    expect(comment).toHaveBeenCalledOnce();
  });

  it("disables comments and export for a view-only guest", async () => {
    await setup({ role: "guest-view", readOnly: true });
    rightClick({ x: 200, y: 200 });
    for (const name of ["Comment here", "Export frame…", "Breakpoint"])
      await expect
        .element(page.getByRole("menuitem", { name, exact: true }))
        .toHaveAttribute("aria-disabled", "true");
  });

  it("deletes the frame", async () => {
    const { project } = await setup();
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: /Delete/ }).click();
    await expect.poll(() => frames(project).map((f) => f.id)).not.toContain(FIRST);
  });

  it("shows the page's snapshots in a submenu and selects one for the frame", async () => {
    const { project } = await setup();
    const snapshot = createSnapshot(project, { pageId: PAGE, name: "Promo applied" });
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Snapshot" }).click();
    await expect
      .element(page.getByRole("menuitemcheckbox", { name: "Default" }))
      .toHaveAttribute("aria-checked", "true");
    await page.getByRole("menuitemcheckbox", { name: "Promo applied" }).click();
    await expect.poll(() => readFrameNode(project, BOARD, FIRST)?.snapshotId).toBe(snapshot?.id);
  });

  it("shows a snapshot in every selected frame of the page", async () => {
    const { project, selection } = await setup();
    const snapshot = createSnapshot(project, { pageId: PAGE, name: "Promo applied" });
    selection.set([FIRST, SECOND]);
    rightClick({ x: 200, y: 200 });
    await page.getByRole("menuitem", { name: "Snapshot" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Promo applied" }).click();
    await expect
      .poll(() => [FIRST, SECOND].map((id) => readFrameNode(project, BOARD, id)?.snapshotId))
      .toEqual([snapshot?.id, snapshot?.id]);
  });

  it("disables the snapshot submenu when the selected frames show different pages", async () => {
    const { project, selection } = await setup();
    project.boards
      .at(BOARD)
      ?.record("nodes")
      ?.at(SECOND)
      ?.update({ pageId: PageId.parse("page00000002") }, "system");
    selection.set([FIRST, SECOND]);
    rightClick({ x: 200, y: 200 });
    await expect
      .element(page.getByRole("menuitem", { name: "Snapshot" }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("shows the same actions as the radial menu in Focus", async () => {
    const { project } = await setup({ mode: "focus" });
    rightClick({ x: 200, y: 200 });
    const radial = page.getByRole("menu", { name: "Board actions" });
    await expect.element(radial.getByRole("menuitem", { name: "More" })).toBeVisible();
    await expect.element(radial.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
    await expect.element(radial.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await radial.getByRole("menuitem", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Duplicate as breakpoint" }).click();
    await expect.poll(() => frames(project)).toHaveLength(4);
  });

  it("disables the actions for a viewer", async () => {
    await setup({ readOnly: true });
    rightClick({ x: 200, y: 200 });
    await expect
      .element(page.getByRole("menuitem", { name: "Duplicate page" }))
      .toHaveAttribute("aria-disabled", "true");
  });
});
