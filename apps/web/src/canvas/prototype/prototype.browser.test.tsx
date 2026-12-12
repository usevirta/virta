import { addPage, DocId, NodeId, PageId, Vid, type ProjectDocAccessor } from "@virta/schema";
import {
  createConnector,
  createFlow,
  createStartingPoint,
  nodeDeletionImpact,
  readFlows,
  readStartingPoints,
} from "@virta/schema/ops";
import { BOARD, frame } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { FrameDeleteDialog } from "../../doc/FrameDeleteDialog";
import { createDeleteRequests } from "../../doc/node-ops";
import { LeftPanelProvider } from "../../panels/left/LeftPanel";
import "../../panels/right/prototype/PrototypePanel";
import { openPanel } from "../../shell/panels/registry";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { createFrameModeStore, FrameModeContext } from "../frame/frame-mode";
import { FRAME, inlineRuntimeDocument, renderFrames, SOURCE } from "../frame/frame-test-utils";
import { createSelectionStore } from "../selection/selection-store";
import { SelectionLayer } from "../selection/SelectionLayer";
import { Viewport } from "../Viewport";
import { FlowArrows, PROTOTYPE_TAB } from "./FlowArrows";
import { createPrototypeStore, PrototypeContext } from "./prototype-store";
import type { FrameEnv } from "../frame/frame-env";
import type { PageOpsContext } from "@virta/schema/ops";

const runtime = vi.hoisted(() => ({ code: "" }));

// Frames load the real runtime bundle, inlined instead of fetched from a render origin.
vi.mock("../frame/frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});
runtime.code = inject("runtimeBundle");

const A = FRAME;
const B = NodeId.parse("frame0000002");
const C = NodeId.parse("frame0000003");
const BUTTON = Vid.parse("a1b2c3d4");
const PAYMENT = {
  id: PageId.parse("page00000002"),
  name: "Payment",
  source: DocId.parse("ffffffff-ffff-4fff-8fff-ffffffffffff"),
};
const DONE = {
  id: PageId.parse("page00000003"),
  name: "Done",
  source: DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd"),
};
const BOX = { y: 120, w: 360, h: 260, viewport: { width: 360, height: 260 } };

/** A page whose button sits `spacer` pixels below the top of the document. */
const pageHtml = (spacer: number) =>
  `<div data-vid="s0s0s0s0" style="height:${spacer}px"></div>` +
  `<button data-vid="${BUTTON}" style="display:block;margin:0 24px;width:140px;height:40px">Continue</button>`;

type Options = { mode?: "classic" | "focus"; theme?: "light" | "dark" };

async function renderPrototype({ mode = "classic", theme = "light" }: Options = {}) {
  await page.viewport(1280, 800);
  const selection = createSelectionStore();
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  const prototype = createPrototypeStore();
  const modes = createFrameModeStore();
  const deletes = createDeleteRequests();
  const rendered = await renderFrames(
    [
      frame(A, { x: 40, ...BOX }),
      frame(B, { x: 520, ...BOX }),
      frame(C, { x: 520, ...BOX, y: 460 }),
    ],
    (project, nodes) => (
      <ThemeProvider>
        <ToastProvider>
          <UiPrefsProvider saved={{ mode, theme }}>
            <MemoryRouter>
              <LeftPanelProvider
                value={{
                  project,
                  boards: [{ id: BOARD, name: "Board 1", order: 0 }],
                  boardId: BOARD,
                  onBoardChange: () => undefined,
                  selection,
                  readOnly: false,
                  pageOps: { projectId: "demo", role: "editor", project } as PageOpsContext,
                  prototype,
                }}
              >
                <Shell
                  aria-label="Project editor"
                  workspace={{ name: "Acme", href: "/w/acme" }}
                  projectName="Checkout"
                  boards={[{ id: BOARD, name: "Board 1" }]}
                  boardId={BOARD}
                >
                  <FrameDeleteDialog requests={deletes} />
                  <Viewport
                    camera={camera}
                    overlay={
                      <>
                        <SelectionLayer project={project} boardId={BOARD} store={selection} />
                        <FrameModeContext value={modes}>
                          <FlowArrows
                            readOnly={false}
                            project={project}
                            boardId={BOARD}
                            selection={selection}
                            store={prototype}
                          />
                        </FrameModeContext>
                      </>
                    }
                  >
                    <PrototypeContext value={prototype}>{nodes}</PrototypeContext>
                  </Viewport>
                </Shell>
              </LeftPanelProvider>
            </MemoryRouter>
          </UiPrefsProvider>
        </ToastProvider>
      </ThemeProvider>
    ),
  );
  // Payment and Done show pages of their own.
  for (const [frameId, page] of [
    [B, PAYMENT],
    [C, DONE],
  ] as const) {
    addPage(
      rendered.project,
      {
        id: page.id,
        name: page.name,
        sourceDocId: page.source,
        meta: { tags: [] },
        attachments: [],
        datasets: {},
        kind: "screen",
        deterministic: false,
      },
      "system",
    );
    rendered.project.boards.at(BOARD)?.record("nodes")?.at(frameId)?.y.set("pageId", page.id);
  }
  await expect.poll(() => rendered.collab.subdoc(SOURCE)).toBeDefined();
  /** Writes the html of another page, as its lock holder's server would deliver it. */
  const writePage = async (source: string, html: string) => {
    await expect.poll(() => rendered.collab.subdoc(source)).toBeDefined();
    const doc = rendered.collab.subdoc(source);
    const text = doc?.getText("html");
    doc?.transact(() => {
      text?.delete(0, text.length);
      text?.insert(0, html);
    });
  };
  return { ...rendered, modes, selection, camera, prototype, deletes, writePage };
}

type Board = Awaited<ReturnType<typeof renderPrototype>>;

function link(project: ProjectDocAccessor, from: NodeId, to: NodeId) {
  const id = createFlow(project, BOARD, {
    from: { frameId: from, vid: BUTTON },
    to: { frameId: to },
  });
  if (id === null) throw new Error("flow not created");
  return id;
}

const arrows = () => document.querySelector("[data-testid=flow-arrows]");
const dot = (flowId: string) =>
  document.querySelector<SVGCircleElement>(`[data-flow-id="${flowId}"] .pf-dot`);
const dotY = (flowId: string) => Number(dot(flowId)?.getAttribute("cy"));

/** Writes the page and waits until the frame reported the button's rect for the arrows. */
async function showPage(board: Board, spacer: number) {
  board.write({ html: pageHtml(spacer) });
  await expect.poll(() => board.prototype.rectsOf(A)?.[BUTTON]?.[0]?.y).toBe(spacer);
}

afterEach(() => {
  localStorage.removeItem("virta.mode");
  localStorage.removeItem("virta.theme");
});

describe("prototype arrows", () => {
  it("are drawn only while the Prototype tab is open", async () => {
    const board = await renderPrototype();
    link(board.project, A, B);
    await expect.element(page.getByRole("tab", { name: "Design" })).toBeVisible();
    expect(arrows()).toBeNull();

    openPanel(PROTOTYPE_TAB);
    await expect.element(page.getByTestId("flow-arrows")).toBeInTheDocument();
    await expect.poll(() => document.querySelectorAll(".pf-flow").length).toBe(1);

    openPanel("inspector.design");
    await expect.poll(arrows).toBeNull();
  });

  it("ignore connectors: a connector between frames is drawing only, never a flow", async () => {
    const board = await renderPrototype();
    const wire = createConnector(board.project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { nodeId: B, x: 0, y: 0 },
    });
    link(board.project, A, C);
    openPanel(PROTOTYPE_TAB);
    await expect.element(page.getByTestId("flow-arrows")).toBeInTheDocument();
    await expect.poll(() => document.querySelectorAll(".pf-flow").length).toBe(1);
    expect(readFlows(board.project, BOARD)).toHaveLength(1);
    expect(readFlows(board.project, BOARD)[0]?.to).toEqual({ frameId: C });
    expect(readStartingPoints(board.project, BOARD)).toEqual([]);
    // Deleting the connector takes no flow or starting point along.
    expect(nodeDeletionImpact(board.project, BOARD, [wire.id])).toMatchObject({
      flows: [],
      startingPoints: [],
    });
  });

  it("follow the source element after a layout change", async () => {
    const board = await renderPrototype();
    const flowId = link(board.project, A, B);
    openPanel(PROTOTYPE_TAB);
    await showPage(board, 0);
    // Frame at board y 120, camera at the origin: the button's middle is 20px into the frame.
    await expect.poll(() => dotY(flowId)).toBe(140);
    board.write({ html: pageHtml(150) });
    await expect.poll(() => dotY(flowId)).toBe(290);
    expect(document.querySelector(`[data-flow-id="${flowId}"] .pf-hot`)).not.toBeNull();
  });

  it("selects the flow when its arrow is clicked and shows it in the tab", async () => {
    const board = await renderPrototype();
    const flowId = link(board.project, A, B);
    board.selection.set([A]);
    openPanel(PROTOTYPE_TAB);
    await showPage(board, 0);
    await expect.poll(() => dot(flowId)).not.toBeNull();
    await userEvent.click(page.getByRole("button", { name: "click · Smart animate" }));
    expect(board.prototype.getSnapshot().flowId).toBe(flowId);
    expect(board.selection.getSnapshot()).toEqual([]);
    const summary = page.getByTestId("flow-summary");
    await expect.element(summary.getByText("Pricing · Element a1b2c3d4")).toBeVisible();
    await expect.element(summary.getByRole("combobox", { name: "Action" })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "Remove link" }));
    expect(readFlows(board.project, BOARD)).toEqual([]);
    expect(board.prototype.getSnapshot().flowId).toBeNull();
  });
});

describe("flow authoring", () => {
  it("drops the selected element on another frame and edits its interaction", async () => {
    const board = await renderPrototype();
    board.selection.set([A]);
    openPanel(PROTOTYPE_TAB);
    await showPage(board, 0);
    board.modes.enter(A, "edit");
    board.modes.selectElement(A, {
      vid: BUTTON,
      tag: "button",
      rect: { x: 24, y: 0, width: 140, height: 40 },
    });
    const handle = page.getByRole("button", { name: "Connect to frame" });
    const target = document.querySelector<HTMLElement>(`[data-node-id="${B}"]`)!;
    await userEvent.dragAndDrop(handle, target, { force: true });
    expect(document.querySelector(".pf-dest")).toBeNull();
    const flow = () => readFlows(board.project, BOARD)[0];
    expect(flow()).toMatchObject({
      from: { frameId: A, vid: BUTTON },
      to: { frameId: B },
      trigger: "click",
      presentation: "navigate",
      animation: "smart",
      durationMs: 300,
      easing: "ease-out",
    });
    const choose = (name: string, value: string) =>
      page.getByRole("combobox", { name, exact: true }).selectOptions(value);
    await choose("Trigger", "keydown");
    await page.getByLabelText("Key", { exact: true }).fill("Escape");
    expect(flow()?.triggerParams).toEqual({ key: "Escape" });
    await choose("Trigger", "after-delay");
    await page.getByLabelText("Delay (ms)").fill("640");
    expect(flow()?.triggerParams).toEqual({ delayMs: 640 });
    await choose("Action", "overlay");
    await choose("Destination", C);
    await choose("Overlay position", "right");
    await page
      .getByRole("checkbox", { name: "Close when clicking outside" })
      .click({ force: true });
    await choose("Type", "slide-up");
    await page.getByLabelText("Duration", { exact: true }).fill("450");
    await choose("Easing", "linear");
    expect(flow()).toMatchObject({
      to: { frameId: C },
      presentation: "overlay",
      overlayPosition: "right",
      closeOnOutsideClick: false,
      animation: "slide-up",
      durationMs: 450,
      easing: "linear",
    });
    await choose("Action", "back");
    expect(flow()?.to).toEqual({ action: "back" });
    expect(flow()?.overlayPosition).toBeUndefined();
    expect(flow()?.closeOnOutsideClick).toBeUndefined();
    await choose("Action", "close-overlay");
    expect(flow()?.to).toEqual({ action: "close-overlay" });
    await choose("Action", "url");
    await page.getByLabelText("URL", { exact: true }).fill("https://example.com");
    expect(flow()?.to).toEqual({ action: "url", url: "https://example.com" });
  });
});

describe("starting points", () => {
  it("copies the first named start from the board and reports clipboard denial", async () => {
    const board = await renderPrototype();
    const start = createStartingPoint(board.project, BOARD, { frameId: B, name: "Payment" });
    openPanel(PROTOTYPE_TAB);
    const copy = page.getByRole("button", { name: "Copy prototype link" });
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("denied"));
    try {
      await copy.click();
      expect(write).toHaveBeenCalledWith(
        `${location.origin}/p/demo/proto/${BOARD}?frame=${B}&start=${start}`,
      );
      await copy.click();
      await expect.element(page.getByText("Could not copy the prototype link")).toBeVisible();
    } finally {
      write.mockRestore();
    }
  });

  it("adds, names and describes a starting point from the selected frame, with a flag on it", async () => {
    const board = await renderPrototype();
    board.selection.set([A]);
    openPanel(PROTOTYPE_TAB);
    const toggle = page.getByRole("switch", { name: "Start a flow here" });
    await toggle.click({ force: true });
    await expect.element(toggle).toBeChecked();
    expect(readStartingPoints(board.project, BOARD)).toMatchObject([
      { name: "Flow 1", frameId: A },
    ]);
    await expect.element(page.getByRole("button", { name: "Starting point Flow 1" })).toBeVisible();

    await page.getByLabelText("Name", { exact: true }).fill("Checkout");
    await userEvent.keyboard("{Enter}");
    await userEvent.fill(page.getByLabelText("Description"), "Card payment");
    await userEvent.click(page.getByLabelText("Name", { exact: true }));
    expect(readStartingPoints(board.project, BOARD)).toMatchObject([
      { name: "Checkout", description: "Card payment" },
    ]);
    await expect
      .element(page.getByRole("button", { name: "Starting point Checkout" }))
      .toBeVisible();

    await toggle.click({ force: true });
    await expect.element(toggle).not.toBeChecked();
    expect(readStartingPoints(board.project, BOARD)).toEqual([]);
  });

  it("lists several starting points of the board, renames, reorders and deletes them", async () => {
    const board = await renderPrototype();
    createStartingPoint(board.project, BOARD, { frameId: A, name: "Checkout" });
    createStartingPoint(board.project, BOARD, { frameId: B, name: "Payment only" });
    createStartingPoint(board.project, BOARD, { frameId: C, name: "Receipt" });
    openPanel(PROTOTYPE_TAB);
    const list = page.getByRole("region", { name: "Flows" });
    const names = () => readStartingPoints(board.project, BOARD).map((start) => start.name);
    await expect.element(list.getByText("Receipt")).toBeVisible();
    expect(document.querySelectorAll(".pf-start")).toHaveLength(3);

    await list.getByText("Payment only").dblClick();
    await page.getByRole("textbox", { name: "Starting point name" }).fill("Card");
    await userEvent.keyboard("{Enter}");
    expect(names()).toEqual(["Checkout", "Card", "Receipt"]);

    (list.getByText("Receipt").element().closest("button") as HTMLElement).focus();
    await userEvent.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(names()).toEqual(["Checkout", "Receipt", "Card"]);

    await userEvent.click(list.getByText("Checkout"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "Move down" }));
    expect(names()).toEqual(["Receipt", "Checkout", "Card"]);

    await userEvent.click(list.getByText("Card"), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "Delete starting point" }));
    expect(names()).toEqual(["Receipt", "Checkout"]);
  });
});

describe("frame delete warning", () => {
  it("lists the flows and starting points that go with the frame and deletes on confirm", async () => {
    const board = await renderPrototype();
    link(board.project, A, B);
    link(board.project, C, A);
    createStartingPoint(board.project, BOARD, { frameId: A, name: "Checkout" });
    board.deletes.request({ project: board.project, boardId: BOARD, ids: [A] });
    const dialog = page.getByRole("dialog", { name: "Delete this frame and its links?" });
    await expect.element(dialog).toBeVisible();
    const flows = dialog.getByRole("list", { name: "Flows that will be deleted" });
    await expect.element(flows.getByText("Pricing → Payment")).toBeVisible();
    await expect.element(flows.getByText("Done → Pricing")).toBeVisible();
    await expect
      .element(dialog.getByRole("list", { name: "Starting points that will be deleted" }))
      .toHaveTextContent("Checkout");

    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(readFlows(board.project, BOARD)).toHaveLength(2);

    board.deletes.request({ project: board.project, boardId: BOARD, ids: [A] });
    await userEvent.click(page.getByRole("button", { name: "Delete", exact: true }));
    expect(readFlows(board.project, BOARD)).toEqual([]);
    expect(readStartingPoints(board.project, BOARD)).toEqual([]);
  });
});

/**
 * `VITE_PROTOTYPE_SHOTS=1` saves the Prototype tab with arrows and flags, a selected frame and the
 * delete warning in Classic and Focus, light and dark, for the visual check against the mock.
 */
const SHOTS: unknown = import.meta.env.VITE_PROTOTYPE_SHOTS;
const SHOTS_DIR = "../../../.vitest/prototype";
const COMBOS = (["classic", "focus"] as const).flatMap((mode) =>
  (["light", "dark"] as const).map((theme) => ({ mode, theme })),
);

describe.runIf(SHOTS === "1")("prototype screenshots", () => {
  it.each(COMBOS)("$mode $theme", async ({ mode, theme }) => {
    const board = await renderPrototype({ mode, theme });
    const flowId = link(board.project, A, B);
    link(board.project, B, C);
    createStartingPoint(board.project, BOARD, { frameId: A, name: "Checkout" });
    createStartingPoint(board.project, BOARD, {
      frameId: C,
      name: "Receipt",
      description: "Last step",
    });
    openPanel(PROTOTYPE_TAB);
    await board.writePage(
      PAYMENT.source,
      '<h2 style="margin:24px;font:600 22px sans-serif">Payment</h2><p style="margin:0 24px 16px">Card details</p>' +
        `<button data-vid="${BUTTON}" style="display:block;margin:0 24px;width:140px;height:40px">Pay</button>`,
    );
    await board.writePage(
      DONE.source,
      '<h2 style="margin:24px;font:600 22px sans-serif">Thank you</h2><p style="margin:0 24px">Order placed</p>',
    );
    await showPage(board, 80);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await page.screenshot({ path: `${SHOTS_DIR}/arrows-${mode}-${theme}.png` });

    board.prototype.selectFlow(flowId);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.screenshot({ path: `${SHOTS_DIR}/flow-${mode}-${theme}.png` });

    board.prototype.selectFlow(null);
    board.selection.set([A]);
    board.write({ html: pageHtml(80) + '<a data-vid="link0001" href="payment.html">Payment</a>' });
    await expect.element(page.getByRole("button", { name: "Convert to flow" })).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await page.screenshot({ path: `${SHOTS_DIR}/frame-${mode}-${theme}.png` });

    board.modes.enter(A, "edit");
    board.modes.selectElement(A, {
      vid: BUTTON,
      tag: "button",
      rect: { x: 24, y: 80, width: 140, height: 40 },
    });
    await expect.element(page.getByRole("button", { name: "Connect to frame" })).toBeVisible();
    await page.screenshot({ path: `${SHOTS_DIR}/handle-${mode}-${theme}.png` });
    board.modes.exit();
    board.deletes.request({ project: board.project, boardId: BOARD, ids: [B] });
    await new Promise((resolve) => setTimeout(resolve, 400));
    await page.screenshot({ path: `${SHOTS_DIR}/delete-${mode}-${theme}.png` });
    board.deletes.cancel();
  });
});

it("converts a selected frame's internal links by page match or explicit destination", async () => {
  const board = await renderPrototype();
  board.write({
    html: '<a data-vid="link0001" href="payment.html">Pay</a><a data-vid="link0002" href="unknown">Finish</a>',
  });
  board.selection.set([A]);
  openPanel(PROTOTYPE_TAB);
  const convert = page.getByRole("button", { name: "Convert to flow" });
  await convert.first().click();
  expect(readFlows(board.project, BOARD)).toMatchObject([
    {
      from: { frameId: A, vid: "link0001" },
      trigger: "click",
      presentation: "navigate",
      to: { frameId: B },
    },
  ]);
  await convert.click();
  await page.getByLabelText("Destination").selectOptions(C);
  expect(readFlows(board.project, BOARD)).toContainEqual(
    expect.objectContaining({ from: { frameId: A, vid: "link0002" }, to: { frameId: C } }),
  );
  await expect.element(convert).not.toBeInTheDocument();
});
