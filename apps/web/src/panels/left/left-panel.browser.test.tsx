import { NodeId, type Node, type ProjectDocAccessor } from "@virta/schema";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createCameraStore } from "../../canvas/camera";
import { NodeLayer } from "../../canvas/NodeLayer";
import { createSelectionStore, type SelectionStore } from "../../canvas/selection/selection-store";
import { SelectionLayer } from "../../canvas/selection/SelectionLayer";
import { Viewport } from "../../canvas/Viewport";
import { BOARD, frame, group, projectWith } from "../../doc/node-test-utils";
import { readBoards } from "../../features/editor/boards";
import { Shell } from "../../shell/Shell";
import { MODE_STORAGE_KEY } from "../../shell/ui-prefs";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { BoardsList } from "./BoardsList";
import { LeftPanelProvider } from "./LeftPanel";

const id = (value: string) => NodeId.parse(value);

type Setup = { project: ProjectDocAccessor; selection: SelectionStore };

async function setup(nodes: Node[], options: { mode?: "classic" | "focus" } = {}): Promise<Setup> {
  const project = projectWith(nodes);
  const selection = createSelectionStore();
  const camera = createCameraStore({ x: 0, y: 0, zoom: 1 });
  const boards = readBoards(project);
  await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: options.mode ?? "classic", theme: "light" }}>
          <MemoryRouter>
            <LeftPanelProvider
              value={{
                project,
                boards,
                boardId: BOARD,
                onBoardChange: () => undefined,
                selection,
                readOnly: false,
              }}
            >
              <Shell
                aria-label="Project editor"
                workspace={{ name: "Acme", href: "/w/acme" }}
                projectName="Checkout"
                boards={[{ id: BOARD, name: "Board 1" }]}
                boardId={BOARD}
                boardsList={<BoardsList />}
              >
                <Viewport
                  camera={camera}
                  overlay={
                    <SelectionLayer
                      project={project}
                      boardId={BOARD}
                      store={selection}
                      readOnly={false}
                    />
                  }
                >
                  <NodeLayer project={project} boardId={BOARD} />
                </Viewport>
              </Shell>
            </LeftPanelProvider>
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  if (options.mode === "focus") await page.getByRole("button", { name: "Layers & pages" }).click();
  await page.getByRole("tab", { name: "Layers" }).click();
  return { project, selection };
}

function surface(): HTMLElement {
  const found = document.querySelector<HTMLElement>(".sel");
  if (!found) throw new Error("No selection surface");
  return found;
}

function clickCanvas(x: number, y: number) {
  const rect = surface().getBoundingClientRect();
  const init = { bubbles: true, cancelable: true, pointerId: 1, button: 0 };
  const at = { clientX: rect.left + x, clientY: rect.top + y };
  surface().dispatchEvent(new PointerEvent("pointerdown", { ...init, ...at }));
  surface().dispatchEvent(new PointerEvent("pointerup", { ...init, ...at }));
}

const layer = (name: string) => page.getByRole("treeitem", { name, exact: true });
const nodeOf = (project: ProjectDocAccessor, nodeId: string) =>
  project.boards.at(BOARD)?.record("nodes")?.get(id(nodeId));
const order = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.list("zOrder")?.toArray();

const TWO: Node[] = [
  frame("frame0000001", { x: 100, y: 100, w: 200, h: 100, name: "Home" }),
  frame("frame0000002", { x: 400, y: 100, w: 200, h: 100, name: "Pricing" }),
];

beforeEach(async () => {
  await page.viewport(1440, 900);
  localStorage.removeItem(MODE_STORAGE_KEY);
});

describe("layers tree", () => {
  it("lists the nodes of the board topmost first, nested by parent", async () => {
    await setup([
      group("group0000001"),
      frame("frame0000001", { name: "Hero", parentId: id("group0000001") }),
      frame("frame0000002", { name: "Footer" }),
    ]);
    const names = () =>
      [...document.querySelectorAll("[role=treeitem]")].map((row) =>
        row.getAttribute("aria-label"),
      );
    await expect.poll(names).toEqual(["Footer", "Group", "Hero"]);
    expect(layer("Group").element().getAttribute("aria-expanded")).toBe("true");
    expect(layer("Hero").element().getAttribute("aria-level")).toBe("2");
  });

  it("selecting a layer selects the node on the canvas", async () => {
    const { selection } = await setup(TWO);
    await layer("Home").click();
    expect(selection.getSnapshot()).toEqual([id("frame0000001")]);
    await expect
      .poll(() => document.querySelectorAll("[data-testid=selection-outline]").length)
      .toBe(1);
    await expect.element(layer("Home")).toHaveAttribute("aria-selected", "true");
  });

  it("selecting a node on the canvas highlights its layer", async () => {
    const { selection } = await setup(TWO);
    clickCanvas(450, 150);
    expect(selection.getSnapshot()).toEqual([id("frame0000002")]);
    await expect.element(layer("Pricing")).toHaveAttribute("aria-selected", "true");
    await expect.element(layer("Home")).toHaveAttribute("aria-selected", "false");
  });

  it("renames a layer on double click, keeps the name in the document and clears it when blank", async () => {
    const { project } = await setup(TWO);
    await layer("Home").dblClick();
    await page.getByRole("textbox", { name: "Layer name" }).fill("Landing");
    await userEvent.keyboard("{Enter}");
    expect(nodeOf(project, "frame0000001")?.name).toBe("Landing");
    await expect.element(layer("Landing")).toBeVisible();

    await layer("Landing").dblClick();
    await page.getByRole("textbox", { name: "Layer name" }).fill("   ");
    await userEvent.keyboard("{Enter}");
    expect(nodeOf(project, "frame0000001")?.name).toBe("Landing");
  });

  it("renames with Enter from the keyboard and cancels with Escape", async () => {
    const { project } = await setup(TWO);
    layer("Pricing").element().focus();
    await userEvent.keyboard("{Enter}");
    await page.getByRole("textbox", { name: "Layer name" }).fill("Plans");
    await userEvent.keyboard("{Escape}");
    expect(nodeOf(project, "frame0000002")?.name).toBe("Pricing");
  });

  it("toggles the layout lock from the row", async () => {
    const { project } = await setup(TWO);
    await layer("Home").hover();
    await page.getByRole("button", { name: "Lock layout" }).first().click();
    expect(nodeOf(project, "frame0000002")?.locked).toBe(true);
    await expect.element(page.getByRole("button", { name: "Unlock layout" })).toBeVisible();
    await page.getByRole("button", { name: "Unlock layout" }).click();
    expect(nodeOf(project, "frame0000002")?.locked).toBe(false);
  });

  it("moves between rows with the arrow keys and selects with Space", async () => {
    const { selection } = await setup(TWO);
    layer("Pricing").element().focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Home");
    await userEvent.keyboard(" ");
    expect(selection.getSnapshot()).toEqual([id("frame0000001")]);
  });

  it("reorders with Alt+Arrow and by dragging a row onto another", async () => {
    const { project } = await setup(TWO);
    layer("Pricing").element().focus();
    await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(order(project)).toEqual(["frame0000002", "frame0000001"]);

    await layer("Pricing").dropTo(layer("Home"), { targetPosition: { x: 20, y: 3 } });
    expect(order(project)).toEqual(["frame0000001", "frame0000002"]);
  });

  it("collapses a parent and reopens it when a child is picked on the canvas", async () => {
    const { selection } = await setup([
      group("group0000001"),
      frame("frame0000001", {
        name: "Hero",
        x: 100,
        y: 100,
        w: 200,
        h: 100,
        parentId: id("group0000001"),
      }),
    ]);
    layer("Group").element().focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(page.getByRole("treeitem", { name: "Hero" }).query()).toBeNull();
    selection.set([id("frame0000001")]);
    await expect.element(layer("Hero")).toBeVisible();
  });

  it("mounts only the visible rows of a long board", async () => {
    const nodes: Node[] = Array.from({ length: 600 }, (_, n) =>
      frame(`frame${String(n).padStart(7, "0")}`, { name: `Layer ${n}` }),
    );
    await setup(nodes);
    await expect.poll(() => document.querySelectorAll("[role=treeitem]").length).toBeGreaterThan(5);
    expect(document.querySelectorAll("[role=treeitem]").length).toBeLessThan(80);
    expect(layer("Layer 599").element().getAttribute("aria-posinset")).toBe("1");
  });
});

describe("boards list", () => {
  it("shows the boards in the Focus navigation card", async () => {
    await setup(TWO, { mode: "focus" });
    await expect.element(page.getByRole("group", { name: "Boards" })).toBeVisible();
    await expect.element(page.getByRole("tree", { name: "Layers" })).toBeVisible();
  });
});
