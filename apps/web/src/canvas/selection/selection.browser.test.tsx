import { NodeId } from "@virta/schema";
import { readFrameNode, setFrameGridOverlay } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { createGridStyle } from "@virta/tokens";
import { useEffect } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createBoardUndo } from "../../doc/undo";
import { Shell } from "../../shell/Shell";
import { useShell, type ShellContextValue } from "../../shell/shell-context";
import { MODE_STORAGE_KEY } from "../../shell/ui-prefs";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { IS_MAC } from "../../shortcuts/registry";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore, type CameraStore } from "../camera";
import { NodeLayer } from "../NodeLayer";
import { Viewport } from "../Viewport";
import { createSelectionStore, type SelectionStore } from "./selection-store";
import { SelectionLayer } from "./SelectionLayer";
import type { ProjectDocAccessor } from "@virta/schema";

const id = (value: string) => NodeId.parse(value);
const A = id("frame0000001");
const B = id("frame0000002");
const C = id("frame0000003");

let shellContext: ShellContextValue | null = null;
function ShellProbe() {
  const value = useShell();
  useEffect(() => {
    shellContext = value;
  }, [value]);
  return null;
}

type Setup = {
  project: ProjectDocAccessor;
  store: SelectionStore;
  camera: CameraStore;
};

async function setup(
  options: { mode?: "classic" | "focus"; readOnly?: boolean } = {},
): Promise<Setup> {
  const project = projectWith([
    frame("frame0000001", { x: 100, y: 100, w: 200, h: 100 }),
    frame("frame0000002", { x: 400, y: 100, w: 200, h: 100 }),
    frame("frame0000003", { x: 100, y: 400, w: 200, h: 100, locked: true }),
  ]);
  const store = createSelectionStore();
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: options.mode ?? "classic", theme: "light" }}>
          <MemoryRouter>
            <Shell
              aria-label="Project editor"
              workspace={{ name: "Acme", href: "/w/acme" }}
              projectName="Checkout"
              boards={[{ id: "b1", name: "Board 1" }]}
              boardId="b1"
            >
              <ShellProbe />
              <Viewport
                camera={camera}
                overlay={
                  <SelectionLayer
                    project={project}
                    boardId={BOARD}
                    store={store}
                    readOnly={options.readOnly ?? false}
                  />
                }
              >
                <NodeLayer project={project} boardId={BOARD} />
              </Viewport>
            </Shell>
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { project, store, camera };
}

function surface(): HTMLElement {
  const found = document.querySelector<HTMLElement>(".sel");
  if (!found) throw new Error("No selection surface");
  return found;
}

/** Canvas point to the pointer coordinates of the page. */
function client(x: number, y: number) {
  const rect = surface().getBoundingClientRect();
  return { clientX: rect.left + x, clientY: rect.top + y };
}

function pointer(type: string, x: number, y: number, init: PointerEventInit = {}) {
  surface().dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      ...client(x, y),
      ...init,
    }),
  );
}

function click(x: number, y: number, init: PointerEventInit = {}) {
  pointer("pointerdown", x, y, init);
  pointer("pointerup", x, y, init);
}

function drag(from: [number, number], to: [number, number], init: PointerEventInit = {}) {
  pointer("pointerdown", from[0], from[1], init);
  pointer("pointermove", (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, init);
  pointer("pointermove", to[0], to[1], init);
  pointer("pointerup", to[0], to[1], init);
}

function key(code: string, init: KeyboardEventInit = {}) {
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: code, code, bubbles: true, cancelable: true, ...init }),
  );
}

function position(project: ProjectDocAccessor, nodeId: string) {
  const node = project.boards.at(BOARD)?.record("nodes")?.at(id(nodeId))?.y;
  return {
    x: Number(node?.get("x")),
    y: Number(node?.get("y")),
    w: Number(node?.get("w")),
    h: Number(node?.get("h")),
    rotation: Number(node?.get("rotation")),
  };
}

const MOD = { metaKey: IS_MAC, ctrlKey: !IS_MAC };
const outlines = () => document.querySelectorAll("[data-testid=selection-outline]").length;

beforeEach(async () => {
  await page.viewport(1440, 900);
  localStorage.removeItem(MODE_STORAGE_KEY);
  shellContext = null;
});

afterEach(() => {
  localStorage.removeItem(MODE_STORAGE_KEY);
});

describe("selection", () => {
  it("selects on click and clears on an empty click", async () => {
    const { store } = await setup();
    click(150, 150);
    expect(store.getSnapshot()).toEqual([A]);
    await expect.poll(outlines).toBe(1);
    click(700, 700);
    expect(store.getSnapshot()).toEqual([]);
    await expect.poll(outlines).toBe(0);
  });

  it("Shift+click toggles a node in and out of the selection", async () => {
    const { store } = await setup();
    click(150, 150);
    click(450, 150, { shiftKey: true });
    expect(store.getSnapshot()).toEqual([A, B]);
    await expect.poll(outlines).toBe(3);
    click(150, 150, { shiftKey: true });
    expect(store.getSnapshot()).toEqual([B]);
    await expect.poll(outlines).toBe(1);
  });

  it("selects every node the marquee touches, and Shift keeps the earlier selection", async () => {
    const { store } = await setup();
    drag([50, 50], [350, 250]);
    expect(store.getSnapshot()).toEqual([A]);
    expect(document.querySelector(".sel-marquee")).toBeNull();
    drag([50, 50], [450, 150]);
    expect(store.getSnapshot()).toEqual([A, B]);
    drag([50, 350], [60, 360], { shiftKey: true });
    expect(store.getSnapshot()).toEqual([A, B]);
  });

  it("Mod+A selects everything, Esc clears it", async () => {
    const { store } = await setup();
    key("KeyA", MOD);
    await expect.poll(() => store.getSnapshot()).toEqual([A, B, C]);
    key("Escape");
    await expect.poll(() => store.getSnapshot()).toEqual([]);
  });

  it("moves with a drag: nothing is written while dragging, one undo step on release", async () => {
    const { project, store } = await setup();
    const undo = createBoardUndo(project);
    let updates = 0;
    project.doc?.on("update", () => {
      updates += 1;
    });
    pointer("pointerdown", 150, 150);
    pointer("pointermove", 200, 180);
    pointer("pointermove", 250, 210);
    expect(updates).toBe(0);
    const el = document.querySelector<HTMLElement>("[data-node-id=frame0000001]");
    expect(el?.style.left).toBe("200px");
    expect(position(project, A).x).toBe(100);
    pointer("pointerup", 250, 210);
    expect(position(project, A)).toMatchObject({ x: 200, y: 160 });
    expect(updates).toBe(1);
    expect(store.getSnapshot()).toEqual([A]);
    undo.undo();
    expect(position(project, A)).toMatchObject({ x: 100, y: 100 });
    undo.destroy();
  });

  it("snaps a drag to the edges of other nodes, shows guides", async () => {
    const { project } = await setup();
    pointer("pointerdown", 150, 150);
    pointer("pointermove", 453, 450);
    expect(document.querySelector<HTMLElement>("[data-node-id=frame0000001]")?.style.left).toBe(
      "400px",
    );
    await expect.poll(() => document.querySelector(".sn-line--x")).not.toBeNull();
    pointer("pointerup", 453, 450);
    expect(position(project, A).x).toBe(400);
    await expect.poll(() => document.querySelector(".sn-line")).toBeNull();
  });

  it("moves freely while Cmd or Ctrl is held", async () => {
    const { project } = await setup();
    pointer("pointerdown", 150, 150);
    pointer("pointermove", 453, 450, { ctrlKey: true });
    await expect.poll(() => document.querySelector(".sn-line")).toBeNull();
    pointer("pointerup", 453, 450, { ctrlKey: true });
    expect(position(project, A).x).toBe(403);
  });

  it("aligns the selection with the Figma shortcuts, one undo step", async () => {
    const { project, store } = await setup();
    store.set([A, B]);
    const undo = createBoardUndo(project);
    await expect.poll(() => document.querySelector(".sel-box--group")).not.toBeNull();
    key("d", { code: "KeyD", altKey: true });
    await expect.poll(() => position(project, A).x).toBe(400);
    undo.undo();
    expect(position(project, A).x).toBe(100);
    undo.destroy();
  });

  it("shows and hides the layout grid of the selected frames with Shift+G, one undo step", async () => {
    const { project, store } = await setup();
    const style = createGridStyle(
      project,
      { name: "Desktop", columns: 4, gutter: 16, margin: 20 },
      "user",
    );
    store.set([A, B]);
    const undo = createBoardUndo(project);
    await expect.poll(() => document.querySelector(".sel-box--group")).not.toBeNull();
    key("G", { code: "KeyG", shiftKey: true });
    await expect.poll(() => readFrameNode(project, BOARD, A)?.gridOverlay).toBe(style.id);
    expect(readFrameNode(project, BOARD, B)?.gridOverlay).toBe(style.id);
    // Drawn on the board over each frame: four columns inside the 20px margins.
    await expect.poll(() => document.querySelectorAll("[data-testid=grid-overlay]").length).toBe(2);
    const columns = document.querySelectorAll<HTMLElement>(
      "[data-node-id=frame0000001] .fr-grid__col",
    );
    expect(columns).toHaveLength(4);
    expect(columns[0]?.style.left).toBe("20px");

    // Both frames in one undo step.
    undo.undo();
    expect(readFrameNode(project, BOARD, A)?.gridOverlay).toBeUndefined();
    expect(readFrameNode(project, BOARD, B)?.gridOverlay).toBeUndefined();
    undo.destroy();

    // Any frame showing a grid: Shift+G hides them all.
    setFrameGridOverlay(project, BOARD, A, style.id);
    key("G", { code: "KeyG", shiftKey: true });
    await expect.poll(() => readFrameNode(project, BOARD, A)?.gridOverlay).toBeUndefined();
    expect(readFrameNode(project, BOARD, B)?.gridOverlay).toBeUndefined();
    await expect.poll(() => document.querySelectorAll("[data-testid=grid-overlay]").length).toBe(0);
  });

  it("leaves the layout grid alone in a read-only session", async () => {
    const { project, store } = await setup({ readOnly: true });
    createGridStyle(project, { name: "Desktop", columns: 4, gutter: 16, margin: 20 }, "user");
    store.set([A]);
    key("G", { code: "KeyG", shiftKey: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readFrameNode(project, BOARD, A)?.gridOverlay).toBeUndefined();
  });

  it("Esc during a drag abandons it", async () => {
    const { project } = await setup();
    pointer("pointerdown", 150, 150);
    pointer("pointermove", 250, 210);
    key("Escape");
    pointer("pointerup", 250, 210);
    expect(position(project, A)).toMatchObject({ x: 100, y: 100 });
    const el = document.querySelector<HTMLElement>("[data-node-id=frame0000001]");
    expect(el?.style.left).toBe("100px");
  });

  it("moves a multi-selection together in one transaction", async () => {
    const { project, store } = await setup();
    store.set([A, B]);
    let updates = 0;
    project.doc?.on("update", () => {
      updates += 1;
    });
    drag([150, 150], [160, 170]);
    expect(position(project, A)).toMatchObject({ x: 110, y: 120 });
    expect(position(project, B)).toMatchObject({ x: 410, y: 120 });
    expect(updates).toBe(1);
  });

  it("moves with the arrow keys, Shift moves 10 px", async () => {
    const { project, store } = await setup();
    store.set([A]);
    await expect
      .poll(() => document.querySelectorAll("[data-testid=selection-outline]").length)
      .toBe(1);
    key("ArrowRight");
    expect(position(project, A).x).toBe(101);
    key("ArrowDown", { shiftKey: true });
    expect(position(project, A).y).toBe(110);
  });

  it("resizes from a handle in one transaction", async () => {
    const { project, store } = await setup();
    store.set([A]);
    await expect.poll(() => document.querySelector("[data-handle=se]")).not.toBeNull();
    const handle = document.querySelector<HTMLElement>("[data-handle=se]");
    if (!handle) throw new Error("no handle");
    const box = handle.getBoundingClientRect();
    const origin = surface().getBoundingClientRect();
    const sx = box.left + box.width / 2 - origin.left;
    const sy = box.top + box.height / 2 - origin.top;
    handle.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 1,
        button: 0,
        ...client(sx, sy),
      }),
    );
    pointer("pointermove", sx + 50, sy + 20);
    pointer("pointerup", sx + 50, sy + 20);
    expect(position(project, A)).toMatchObject({ x: 100, y: 100, w: 250, h: 120 });
  });

  it("rotates from the rotate handle", async () => {
    const { project, store } = await setup();
    store.set([A]);
    await expect.poll(() => document.querySelector("[data-handle=rotate]")).not.toBeNull();
    const handle = document.querySelector<HTMLElement>("[data-handle=rotate]");
    if (!handle) throw new Error("no handle");
    const box = handle.getBoundingClientRect();
    const origin = surface().getBoundingClientRect();
    const sx = box.left + box.width / 2 - origin.left;
    const sy = box.top + box.height / 2 - origin.top;
    handle.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 1,
        button: 0,
        ...client(sx, sy),
      }),
    );
    // Center of A is (200, 150): move the pointer to its right, a quarter turn.
    pointer("pointermove", 400, 150);
    pointer("pointerup", 400, 150);
    expect(position(project, A).rotation).toBeCloseTo(90, 0);
  });

  it("shows a locked node as selected but does not move it", async () => {
    const { project, store } = await setup();
    click(150, 450);
    expect(store.getSnapshot()).toEqual([C]);
    await expect.poll(() => page.getByRole("img", { name: "Locked" }).query()).not.toBeNull();
    expect(document.querySelector("[data-testid=transform-handles]")).toBeNull();
    drag([150, 450], [250, 500]);
    expect(position(project, C)).toMatchObject({ x: 100, y: 400 });
    key("ArrowRight");
    expect(position(project, C).x).toBe(100);
  });

  it("does not transform in a read-only session", async () => {
    const { project, store } = await setup({ readOnly: true });
    click(150, 150);
    expect(store.getSnapshot()).toEqual([A]);
    expect(document.querySelector("[data-testid=transform-handles]")).toBeNull();
    drag([150, 150], [250, 250]);
    expect(position(project, A)).toMatchObject({ x: 100, y: 100 });
  });

  it("ignores Mod+A while a text field has focus", async () => {
    const { store } = await setup();
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "a",
        code: "KeyA",
        ...MOD,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(store.getSnapshot()).toEqual([]);
    input.remove();
  });
});

describe("Focus inspector anchor", () => {
  it("anchors the card to the selection screen rectangle and follows pan, zoom and move", async () => {
    const { camera, project, store } = await setup({ mode: "focus" });
    const anchor = () => shellContext?.store.getState().inspectorAnchor ?? null;
    expect(anchor()).toBeNull();
    store.set([A]);
    const origin = () => surface().getBoundingClientRect();
    await expect.poll(anchor).not.toBeNull();
    expect(anchor()).toEqual({
      left: Math.round(origin().left + 100),
      top: Math.round(origin().top + 100),
      width: 200,
      height: 100,
    });
    await expect.element(page.getByRole("region", { name: "Inspector" })).toBeVisible();

    camera.panBy(40, 25);
    await expect.poll(() => anchor()?.left).toBe(Math.round(origin().left + 140));
    expect(anchor()?.top).toBe(Math.round(origin().top + 125));

    camera.zoomAt(2, { x: 0, y: 0 });
    await expect.poll(() => anchor()?.width).toBe(400);

    store.set([A, B]);
    await expect.poll(() => anchor()?.width).toBe(1000);

    store.set([A]);
    await expect.poll(() => anchor()?.width).toBe(400);
    shellContext?.store.setInspectorOpen(false);
    camera.panBy(10, 0);
    await expect
      .poll(() => anchor()?.left)
      .toBe(Math.round(origin().left + 100 * 2 + camera.getSnapshot().x));

    // Moving the node moves the anchor with it.
    key("ArrowRight", { shiftKey: true });
    await expect
      .poll(() => anchor()?.left)
      .toBe(Math.round(origin().left + 110 * 2 + camera.getSnapshot().x));
    expect(position(project, A).x).toBe(110);

    store.clear();
    await expect.poll(anchor).toBeNull();
  });
});
