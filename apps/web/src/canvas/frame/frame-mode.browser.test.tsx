import { pageSourceDoc } from "@virta/schema";
import { BOARD } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { describe, expect, inject, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { applyVisualEdit } from "../../editor/visual/apply";
import { pageUndoLive } from "../../editor/visual/useVisualUndo";
import { createLockApi } from "../../locks/lock-api";
import { createPageLocks } from "../../locks/page-locks";
import { PageLocksContext } from "../../locks/usePageLock";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { IS_MAC, registerShortcut } from "../../shortcuts/registry";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { createSelectionStore } from "../selection/selection-store";
import { SelectionLayer } from "../selection/SelectionLayer";
import { Viewport } from "../Viewport";
import { createFrameModeStore, FrameModeContext } from "./frame-mode";
import { FRAME, inlineRuntimeDocument, renderFrame, SOURCE } from "./frame-test-utils";
import { FrameModeBar } from "./FrameModeBar";
import type { FrameEnv } from "./frame-env";

const runtime = vi.hoisted(() => ({ code: "" }));

// Frames load the real runtime bundle, inlined instead of fetched from a render origin.
vi.mock("./frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

runtime.code = inject("runtimeBundle");

const PROJECT = "project-1";
const LOCK_PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const SINCE = "2026-10-06T10:00:00.000Z";
const GRANT = { actorId: ME, actorKind: "user", actorName: "Gabry", since: SINCE, token: "t" };

/** Where the frame sits on screen (camera at the origin, zoom 1, Classic canvas offset aside). */
const FRAME_BOX = { x: 40, y: 120, w: 400, h: 300 };

/** A title, a paragraph and a block page script appends (it has no vid). */
const PAGE_HTML =
  '<h1 data-vid="a1b2c3d4" style="margin:0;height:60px;font:600 24px sans-serif">Pricing</h1>' +
  '<p data-vid="b2c3d4e5" style="margin:0;height:40px">Plans for every team</p>';
const PAGE_JS =
  "const extra = document.createElement('div'); extra.style.height = '40px';" +
  "extra.textContent = 'Added by script'; document.body.append(extra);";

type Options = { locked?: boolean; mode?: "classic" | "focus"; theme?: "light" | "dark" };

async function renderBoard({ locked = false, mode = "classic", theme = "light" }: Options = {}) {
  await page.viewport(1280, 800);
  const selection = createSelectionStore();
  const modes = createFrameModeStore();
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  const { client, calls } = fakeApi({
    [`POST ${LOCK_PATH}`]: locked
      ? jsonResponse(
          {
            error: {
              code: "locked",
              message: "Locked",
              details: { holder: "Maya Lin", since: SINCE },
            },
          },
          { status: 423 },
        )
      : jsonResponse(GRANT),
    [`POST ${LOCK_PATH}/heartbeat`]: jsonResponse(GRANT),
    [`DELETE ${LOCK_PATH}`]: jsonResponse({ released: true }),
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
  });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  const rendered = await renderFrame(
    { ...FRAME_BOX, viewport: { width: FRAME_BOX.w, height: FRAME_BOX.h } },
    (project, nodes) => (
      <ThemeProvider>
        <ToastProvider>
          <UiPrefsProvider saved={{ mode, theme }}>
            <MemoryRouter>
              <PageLocksContext value={{ locks, project }}>
                <Shell
                  aria-label="Project editor"
                  workspace={{ name: "Acme", href: "/w/acme" }}
                  projectName="Checkout"
                  boards={[{ id: "b1", name: "Board 1" }]}
                  boardId="b1"
                >
                  <FrameModeContext value={modes}>
                    <Viewport
                      camera={camera}
                      overlay={
                        <>
                          <SelectionLayer
                            project={project}
                            boardId={BOARD}
                            store={selection}
                            frameModes={modes}
                          />
                          <FrameModeBar
                            project={project}
                            boardId={BOARD}
                            selection={selection}
                            modes={modes}
                            enabled
                          />
                        </>
                      }
                    >
                      {nodes}
                    </Viewport>
                  </FrameModeContext>
                </Shell>
              </PageLocksContext>
            </MemoryRouter>
          </UiPrefsProvider>
        </ToastProvider>
      </ThemeProvider>
    ),
  );
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  rendered.write({ html: PAGE_HTML, js: PAGE_JS });
  // The runtime of the written document runs once its script added the extra block.
  const surface = () => document.querySelector<HTMLElement>(".sel");
  /** Screen position of a point of the frame document, relative to the selection surface. */
  const at = (x: number, y: number) => {
    const origin = rendered.iframe()?.getBoundingClientRect();
    const box = surface()?.getBoundingClientRect();
    return {
      x: (origin?.left ?? 0) - (box?.left ?? 0) + x,
      y: (origin?.top ?? 0) - (box?.top ?? 0) + y,
    };
  };
  const outline = () => document.querySelector<HTMLElement>("[data-testid=element-outline]");
  const banner = () => document.querySelector<HTMLElement>(".lk-banner");
  const bannerText = () => banner()?.querySelector(".lk-banner__text")?.textContent ?? null;
  return {
    ...rendered,
    selection,
    modes,
    locks,
    calls,
    camera,
    surface,
    at,
    outline,
    banner,
    bannerText,
  };
}

type Board = Awaited<ReturnType<typeof renderBoard>>;

/** Double clicks the frame at a point of its document, through the selection surface. */
async function doubleClickFrame(board: Board, x: number, y: number) {
  const surface = board.surface();
  if (!surface) throw new Error("No selection surface");
  await userEvent.dblClick(surface, { position: board.at(x, y) });
}

/** Clicks into the live frame at a point of its document, as a pointer would. */
async function clickInFrame(board: Board, x: number, y: number) {
  const iframe = board.iframe();
  if (!iframe) throw new Error("No frame");
  await userEvent.click(iframe, { position: { x, y } });
}

/**
 * Double clicks the frame until edit mode picked an element: the first documents (before the
 * written source loads) may not answer yet.
 */
async function enterEditAt(board: Board, x: number, y: number) {
  for (let attempt = 1; ; attempt++) {
    if (board.modes.getSnapshot().mode !== "board") board.modes.exit();
    await doubleClickFrame(board, x, y);
    try {
      await expect.poll(() => board.outline(), { timeout: 1000 }).not.toBeNull();
      return;
    } catch (error) {
      if (attempt === 8) throw error;
    }
  }
}

describe("frame modes", () => {
  it("selects the frame on click in board mode, the iframe never takes the pointer", async () => {
    const board = await renderBoard();
    const surface = board.surface();
    if (!surface) throw new Error("No selection surface");
    await userEvent.click(surface, { position: board.at(20, 20) });
    expect(board.selection.getSnapshot()).toEqual([FRAME]);
    expect(board.modes.getSnapshot().mode).toBe("board");
    expect(board.iframe()?.hasAttribute("inert")).toBe(true);
    expect(board.banner()).toBeNull();
  });

  it("enters edit mode on double click and selects the element under the pointer", async () => {
    const board = await renderBoard();
    await enterEditAt(board, 20, 20);
    expect(board.modes.getSnapshot()).toMatchObject({ frameId: FRAME, mode: "edit" });
    expect(board.selection.getSnapshot()).toEqual([FRAME]);
    expect(board.outline()?.dataset.elementVid).toBe("a1b2c3d4");
    await expect.poll(() => board.bannerText()).toBe("Editing Pricing");
    // Edit mode took the page lock.
    await expect
      .poll(() => board.calls.some((call) => call.method === "POST" && call.url === LOCK_PATH))
      .toBe(true);
  });

  it("reports the vid of an element clicked in edit mode and outlines it", async () => {
    const board = await renderBoard();
    await enterEditAt(board, 20, 20);
    await clickInFrame(board, 20, 80);
    await expect.poll(() => board.outline()?.dataset.elementVid).toBe("b2c3d4e5");
    expect(board.modes.getSnapshot().element).toMatchObject({
      vid: "b2c3d4e5",
      tag: "p",
      rect: { x: 0, y: 60, width: FRAME_BOX.w, height: 40 },
    });
    const outline = board.outline();
    expect(outline?.style.top).toBe("60px");
    expect(outline).toHaveTextContent("p");
  });

  it("reports the selected element's rendered state while the frame runs", async () => {
    const board = await renderBoard();
    await enterEditAt(board, 20, 20);
    const inspected = () => board.modes.getSnapshot().inspected;
    await expect.poll(() => inspected()?.info?.tag).toBe("h1");
    expect(inspected()).toMatchObject({
      vid: "a1b2c3d4",
      info: { text: "Pricing", textOnly: true, styles: { "font-size": "24px" } },
    });
    await clickInFrame(board, 20, 80);
    await expect.poll(() => inspected()?.info?.tag).toBe("p");

    // Zoomed out below the live threshold the iframe is unloaded: nothing stale stays.
    board.camera.setCamera({ x: 0, y: 0, zoom: 0.2 });
    await expect.poll(board.iframe).toBeNull();
    expect(board.modes.getSnapshot().mode).toBe("edit");
    expect(inspected()).toBeNull();
  });

  it("undoes a visual edit with Cmd/Ctrl+Z in one step, over the board undo", async () => {
    const boardUndo = vi.fn();
    const removeBoardUndo = registerShortcut({
      id: "edit.undo",
      combo: "mod+z",
      group: "edit",
      labelKey: "edit.undo",
      run: boardUndo,
    });
    const board = await renderBoard();
    await enterEditAt(board, 20, 20);
    await expect.poll(() => board.calls.some((call) => call.url === LOCK_PATH)).toBe(true);
    const doc = board.collab.subdoc(SOURCE);
    if (!doc) throw new Error("No source");
    const source = pageSourceDoc(doc);
    const before = source.get("html");
    const result = applyVisualEdit(
      {
        source,
        vid: "a1b2c3d4",
        breakpointId: "base",
        breakpoints: { breakpoints: [{ id: "base", width: 1280 }], defaultBreakpointId: "base" },
        canWrite: true,
      },
      { type: "style", decls: { color: "red" } },
    );
    expect(result).toEqual({ status: "applied" });
    expect(source.get("html")).toContain("virta-a1b2c3d4");

    board.surface()?.focus();
    const mod = IS_MAC ? "Meta" : "Control";
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect.poll(() => source.get("managedCss")).toBe("");
    expect(source.get("html")).toBe(before);
    expect(boardUndo).not.toHaveBeenCalled();
    await userEvent.keyboard(`{${mod}>}{Shift>}z{/Shift}{/${mod}}`);
    await expect.poll(() => source.get("managedCss")).toContain("color: red;");

    // Back on the board, the board undo has the key again.
    board.modes.exit();
    await expect.poll(() => board.modes.getSnapshot().mode).toBe("board");
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect.poll(() => boardUndo.mock.calls.length).toBe(1);
    removeBoardUndo();
  });

  it("keeps Cmd/Ctrl+Z off the board in edit mode without the lock", async () => {
    const boardUndo = vi.fn();
    // As the editor's board undo: paused while a page owns the keys.
    const removeBoardUndo = registerShortcut({
      id: "edit.undo",
      combo: "mod+z",
      group: "edit",
      labelKey: "edit.undo",
      when: () => !pageUndoLive(),
      run: boardUndo,
    });
    const board = await renderBoard({ locked: true });
    await enterEditAt(board, 20, 20);
    await expect
      .poll(() => board.calls.some((call) => call.method === "POST" && call.url === LOCK_PATH))
      .toBe(true);
    await expect.poll(() => board.collab.subdoc(SOURCE) !== undefined).toBe(true);
    board.surface()?.focus();
    const mod = IS_MAC ? "Meta" : "Control";
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    expect(boardUndo).not.toHaveBeenCalled();

    board.modes.exit();
    await expect.poll(() => board.modes.getSnapshot().mode).toBe("board");
    await userEvent.keyboard(`{${mod}>}z{/${mod}}`);
    await expect.poll(() => boardUndo.mock.calls.length).toBe(1);
    removeBoardUndo();
  });

  it("signals an element that page script created", async () => {
    const board = await renderBoard();
    await enterEditAt(board, 20, 20);
    await clickInFrame(board, 20, 120);
    await expect.poll(() => board.modes.getSnapshot().element?.vid).toBeNull();
    await expect.poll(board.outline).not.toBeNull();
    expect(board.outline()).toHaveTextContent("div · created by page script");
    expect(board.outline()?.classList).toContain("fm-el--missing");
  });

  it("enters interaction mode with Enter and leaves it with Esc", async () => {
    const board = await renderBoard();
    const surface = board.surface();
    if (!surface) throw new Error("No selection surface");
    await userEvent.click(surface, { position: board.at(20, 20) });
    await userEvent.keyboard("{Enter}");
    expect(board.modes.getSnapshot()).toMatchObject({ frameId: FRAME, mode: "interact" });
    await expect
      .poll(() => board.bannerText())
      .toBe("Interacting with Pricing · events go to the page");
    expect(board.iframe()?.hasAttribute("inert")).toBe(false);
    expect(board.iframe()?.classList).toContain("fr-iframe--active");
    // The iframe has the keys now: Esc reaches the host through the runtime.
    await expect.poll(() => document.activeElement).toBe(board.iframe());
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => board.modes.getSnapshot().mode).toBe("board");
    expect(board.selection.getSnapshot()).toEqual([FRAME]);
    expect(board.banner()).toBeNull();
  });

  it("leaves edit mode with Esc and when the frame is deselected", async () => {
    const board = await renderBoard();
    await enterEditAt(board, 20, 20);
    const surface = board.surface();
    surface?.focus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => board.modes.getSnapshot().mode).toBe("board");
    expect(board.selection.getSnapshot()).toEqual([FRAME]);
    // The lock goes with the mode.
    await expect
      .poll(() => board.calls.some((call) => call.method === "DELETE" && call.url === LOCK_PATH))
      .toBe(true);

    await enterEditAt(board, 20, 20);
    board.selection.clear();
    expect(board.modes.getSnapshot().mode).toBe("board");
    await expect.poll(board.outline).toBeNull();
  });

  it("shows the read-only indicator without the lock and still selects elements", async () => {
    const board = await renderBoard({ locked: true });
    await enterEditAt(board, 20, 20);
    await expect.poll(() => board.bannerText()).toBe("Maya Lin is editing · view only");
    await clickInFrame(board, 20, 80);
    await expect.poll(() => board.outline()?.dataset.elementVid).toBe("b2c3d4e5");
    expect(board.outline()?.classList).toContain("fm-el--readonly");
  });
});

/**
 * Visual check against the mock (shell.js `updateBanner`, board.css `.bd-el-sel`): run with
 * `VITE_FRAME_MODE_SHOTS=1` to save the edit, interaction and read-only banners in Classic and
 * Focus, light and dark, under `apps/web/.vitest/frame-modes/` (ignored by git).
 */
const SHOTS: unknown = import.meta.env.VITE_FRAME_MODE_SHOTS;
const SHOTS_DIR = "../../../.vitest/frame-modes";
const COMBOS = (["classic", "focus"] as const).flatMap((mode) =>
  (["light", "dark"] as const).map((theme) => ({ mode, theme })),
);

describe.runIf(SHOTS === "1")("frame modes screenshots", () => {
  it.each(COMBOS)("$mode $theme", async ({ mode, theme }) => {
    const board = await renderBoard({ mode, theme });
    await enterEditAt(board, 20, 80);
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.screenshot({ path: `${SHOTS_DIR}/edit-${mode}-${theme}.png` });
    board.modes.enter(FRAME, "interact");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.screenshot({ path: `${SHOTS_DIR}/interact-${mode}-${theme}.png` });
  });

  it.each(COMBOS)("read-only $mode $theme", async ({ mode, theme }) => {
    const board = await renderBoard({ mode, theme, locked: true });
    await enterEditAt(board, 20, 80);
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.screenshot({ path: `${SHOTS_DIR}/readonly-${mode}-${theme}.png` });
  });
});
