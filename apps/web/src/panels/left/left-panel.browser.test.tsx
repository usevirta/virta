import {
  addNode,
  DocId,
  NodeId,
  PageId,
  Snapshot,
  type Node,
  type PageKind,
  type ProjectDocAccessor,
  type ProjectRole,
} from "@virta/schema";
import {
  createSnapshot,
  readFrameNode,
  setFrameSnapshot,
  readBoards,
  readZOrder,
} from "@virta/schema/ops";
import { createPage, type PageSourcesApi } from "@virta/schema/ops";
import { BOARD, frame, group, projectWith } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createCameraStore } from "../../canvas/camera";
import { NodeLayer } from "../../canvas/NodeLayer";
import { createSelectionStore, type SelectionStore } from "../../canvas/selection/selection-store";
import { SelectionLayer } from "../../canvas/selection/SelectionLayer";
import { Viewport } from "../../canvas/Viewport";
import { Shell } from "../../shell/Shell";
import { MODE_STORAGE_KEY } from "../../shell/ui-prefs";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { BoardsList } from "./BoardsList";
import { LeftPanelProvider } from "./LeftPanel";

const id = (value: string) => NodeId.parse(value);

function fakePageApi(): PageSourcesApi {
  const next = () => Promise.resolve(DocId.parse(crypto.randomUUID()));
  return { create: next, duplicate: next };
}

type Setup = { project: ProjectDocAccessor; selection: SelectionStore };

type Options = {
  recordFrame?: (id: NodeId) => void;
  mode?: "classic" | "focus";
  role?: ProjectRole;
  tab?: "Layers" | "Pages";
  pages?: [string, PageKind?][];
  /** Adds a frame named "Landing" showing the first page. */
  frames?: boolean;
  project?: ProjectDocAccessor;
};

async function setup(nodes: Node[], options: Options = {}): Promise<Setup> {
  const project = options.project ?? projectWith(nodes);
  if (options.pages) await addPages(project, options.pages);
  if (options.frames) {
    const pid = PageId.parse(project.pages.ids()[0]);
    addNode(project, BOARD, frame("frame0000001", { pageId: pid, name: "Landing" }), "system");
  }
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
                recordFrame: options.recordFrame,
                boards,
                boardId: BOARD,
                onBoardChange: () => undefined,
                selection,
                readOnly: false,
                pageOps: {
                  projectId: "p-1",
                  role: options.role ?? "editor",
                  project,
                  api: fakePageApi(),
                },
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
  await page.getByRole("tab", { name: options.tab ?? "Layers" }).click();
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
const order = (project: ProjectDocAccessor) => readZOrder(project, BOARD);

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

const pageNames = (project: ProjectDocAccessor) =>
  project.pages
    .ids()
    .map((pid) => String(project.pages.get(pid)?.name))
    .sort();

async function addPages(project: ProjectDocAccessor, names: [string, PageKind?][]) {
  const context = { projectId: "p-1", role: "editor" as const, project, api: fakePageApi() };
  for (const [name, kind] of names) await createPage(context, { name, kind });
}

describe("pages list", () => {
  it("lists pages with their kind and filters by name ignoring case and diacritics", async () => {
    const project = projectWith([]);
    await addPages(project, [["Café menu"], ["Welcome", "email"], ["Footer", "fragment"]]);
    await setup([], { tab: "Pages", project });
    await expect.element(page.getByRole("button", { name: "Email: Welcome" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Fragment: Footer" })).toBeVisible();
    await page.getByRole("searchbox", { name: "Search pages" }).fill("CAFE");
    await expect.element(page.getByRole("button", { name: "Screen: Café menu" })).toBeVisible();
    await expect.element(page.getByText("Welcome")).not.toBeInTheDocument();
    await page.getByRole("searchbox", { name: "Search pages" }).fill("zzz");
    await expect.element(page.getByText("No matching pages")).toBeVisible();
  });

  it("creates a page and renames it inline", async () => {
    const { project } = await setup([], { tab: "Pages" });
    await page.getByRole("button", { name: "New page" }).click();
    const field = page.getByRole("textbox", { name: "Page name" });
    await expect.element(field).toHaveValue("Page 1");
    await field.fill("Pricing");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("button", { name: "Screen: Pricing" })).toBeVisible();
    expect(pageNames(project)).toEqual(["Pricing"]);
  });

  it("duplicates a page with a localized copy name", async () => {
    const { project } = await setup([], { tab: "Pages", pages: [["Home"]] });
    await page.getByRole("button", { name: "Page actions: Home" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect.element(page.getByRole("button", { name: "Screen: Home copy" })).toBeVisible();
    expect(pageNames(project)).toEqual(["Home", "Home copy"]);
  });

  it("confirms a delete listing the frames that show the page", async () => {
    const { project } = await setup([], { tab: "Pages", pages: [["Home"]], frames: true });
    await page.getByRole("button", { name: "Page actions: Home" }).click();
    await page.getByRole("menuitem", { name: "Delete page" }).click();
    await expect.element(page.getByRole("dialog", { name: "Delete this page?" })).toBeVisible();
    await expect
      .element(page.getByRole("list", { name: "Frames that will be deleted" }))
      .toBeVisible();
    await expect.element(page.getByText("Board 1 · Landing")).toBeVisible();
    await page.getByRole("button", { name: "Delete page" }).click();
    expect(pageNames(project)).toEqual([]);
    expect(project.boards.at(BOARD)?.record("nodes")?.size).toBe(0);
  });

  it("offers no mutating action to a viewer", async () => {
    await setup([], { tab: "Pages", pages: [["Home"]], role: "viewer" });
    await expect.element(page.getByRole("button", { name: "New page" })).toBeDisabled();
    await page.getByRole("button", { name: "Page actions: Home" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Delete page" })).toBeDisabled();
  });

  it("works in the Focus navigation card", async () => {
    await setup([], { mode: "focus", tab: "Pages", pages: [["Home"]] });
    await expect.element(page.getByRole("button", { name: "Screen: Home" })).toBeVisible();
  });

  it("sets the typed drag payload with the page id", async () => {
    const { project } = await setup([], { tab: "Pages", pages: [["Home"]] });
    const row = document.querySelector<HTMLElement>("[data-kind]");
    const data = new DataTransfer();
    row?.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: data }));
    const pid = project.pages.ids()[0];
    expect(JSON.parse(data.getData("application/x-virta-page"))).toEqual({
      pageId: pid,
      projectId: "p-1",
    });
  });
});

it("expands a page, places a state once and records from the selected frame", async () => {
  const recordFrame = vi.fn();
  const { project, selection } = await setup([], {
    tab: "Pages",
    pages: [["Home"]],
    frames: true,
    recordFrame,
  });
  const pageId = PageId.parse(project.pages.ids()[0]);
  const snap = createSnapshot(project, { pageId, name: "Signed in" });
  const caret = page.getByRole("button", { name: "Show snapshots for Home" });
  await caret.click();
  const state = page.getByRole("button", { name: "Signed in", exact: true });
  await state.click();
  const selected = NodeId.parse(selection.getSnapshot()[0]);
  expect(readFrameNode(project, BOARD, selected)?.snapshotId).toBe(snap?.id);
  await state.click();
  expect(readZOrder(project, BOARD)).toHaveLength(2);
  await page.getByRole("button", { name: "Record new state…" }).click();
  expect(recordFrame).toHaveBeenCalledWith(selected);
  await caret.click();
  await expect.element(state).not.toBeInTheDocument();
});

it("lets viewers reveal an existing state without placing or recording frames", async () => {
  const { project, selection } = await setup([], {
    tab: "Pages",
    mode: "focus",
    role: "viewer",
    pages: [["Home"]],
    frames: true,
  });
  const pageId = PageId.parse(project.pages.ids()[0]);
  const snap = createSnapshot(project, { pageId, name: "Open" });
  if (!snap) throw new Error("Missing snapshot");
  setFrameSnapshot(project, BOARD, id("frame0000001"), snap.id);
  createSnapshot(project, { pageId, name: "Closed" });
  await page.getByRole("button", { name: "Show snapshots for Home" }).click();
  await expect.element(page.getByRole("button", { name: "Closed", exact: true })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Record new state…" })).toBeDisabled();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  expect(selection.getSnapshot()).toEqual([id("frame0000001")]);
});

it("opens the repair review from the affected state", async () => {
  const { project } = await setup([], { tab: "Pages", pages: [["Home"]] });
  const snapshot = Snapshot.parse({
    id: "snap00000001",
    pageId: project.pages.ids()[0],
    name: "Cart",
    actions: [{ t: "click", target: { vid: "abcd1234", fallback: { text: "Cart" } } }],
    repair: [{ actionIndex: 0, proposedVid: "abcd5678" }],
  });
  project.snapshots.set(snapshot.id, snapshot, "user");
  await page.getByRole("button", { name: "Show snapshots for Home" }).click();
  await page.getByRole("button", { name: "Repair", exact: true }).click();
  await expect.element(page.getByRole("dialog").getByText("abcd5678")).toBeVisible();
});
