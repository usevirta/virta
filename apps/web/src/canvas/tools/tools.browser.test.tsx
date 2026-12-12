import { NodeId } from "@virta/schema";
import { readZOrder } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Shell } from "../../shell/Shell";
import { MODE_STORAGE_KEY } from "../../shell/ui-prefs";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { IS_MAC } from "../../shortcuts/registry";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { createSelectionStore, type SelectionStore } from "../selection/selection-store";
import { SelectionLayer } from "../selection/SelectionLayer";
import { Viewport } from "../Viewport";
import { EditShortcuts } from "./EditShortcuts";
import { useActiveTool, useToolShortcuts } from "./tool-hooks";
import { createToolStore, type ToolStore } from "./tool-store";
import { Toolbar } from "./Toolbar";
import type { ProjectDocAccessor } from "@virta/schema";

const id = (value: string) => NodeId.parse(value);
const A = id("frame0000001");
const B = id("frame0000002");
const LOCKED = id("frame0000003");

function Editor({
  project,
  selection,
  tools,
  readOnly,
}: {
  project: ProjectDocAccessor;
  selection: SelectionStore;
  tools: ToolStore;
  readOnly: boolean;
}) {
  const tool = useActiveTool(tools);
  useToolShortcuts(tools);
  return (
    <Shell
      aria-label="Project editor"
      workspace={{ name: "Acme", href: "/w/acme" }}
      projectName="Checkout"
      boards={[{ id: "b1", name: "Board 1" }]}
      boardId="b1"
      tools={<Toolbar store={tools} />}
    >
      <input aria-label="Notes" />
      <EditShortcuts
        project={project}
        boardId={BOARD}
        selection={selection}
        readOnly={readOnly}
        active={tool === "select"}
      />
      <Viewport
        camera={createCameraStore({ x: 0, y: 0, zoom: 1 })}
        handTool={tool === "hand"}
        overlay={
          <SelectionLayer
            project={project}
            boardId={BOARD}
            store={selection}
            enabled={tool === "select"}
          />
        }
      />
    </Shell>
  );
}

async function setup(options: { mode?: "classic" | "focus"; readOnly?: boolean } = {}) {
  const project = projectWith([
    frame("frame0000001", { x: 100, y: 100, name: "Home" }),
    frame("frame0000002", { x: 600, y: 100 }),
    frame("frame0000003", { x: 100, y: 500, locked: true }),
  ]);
  const selection = createSelectionStore();
  const tools = createToolStore();
  await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: options.mode ?? "classic", theme: "light" }}>
          <MemoryRouter>
            <Editor
              project={project}
              selection={selection}
              tools={tools}
              readOnly={options.readOnly ?? false}
            />
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return { project, selection, tools };
}

function key(code: string, init: KeyboardEventInit = {}, target: EventTarget = window) {
  const letter = /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : code;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: letter,
      code,
      bubbles: true,
      cancelable: true,
      composed: true,
      ...init,
    }),
  );
}

const MOD = { metaKey: IS_MAC, ctrlKey: !IS_MAC };
const ids = (project: ProjectDocAccessor) => readZOrder(project, BOARD);
const nodeOf = (project: ProjectDocAccessor, nodeId: string) =>
  project.boards.at(BOARD)?.record("nodes")?.get(id(nodeId));
const notes = () =>
  document.querySelector<HTMLInputElement>("input[aria-label=Notes]") as HTMLInputElement;
const toolButton = (name: string) => page.getByRole("button", { name, exact: true });

beforeEach(async () => {
  await page.viewport(1440, 900);
  localStorage.removeItem(MODE_STORAGE_KEY);
});

afterEach(() => {
  localStorage.removeItem(MODE_STORAGE_KEY);
});

describe("toolbar", () => {
  it("renders in the Classic top bar toolbar and in the Focus dock", async () => {
    await setup();
    await expect.element(toolButton("Move")).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector(".cl-top .v-toolgroup")).not.toBeNull();
    expect(document.querySelector(".fc-dock")).toBeNull();
    await page.getByRole("radio", { name: "Focus" }).click();
    await expect.poll(() => document.querySelector(".fc-dock .v-tool--dock")).not.toBeNull();
    await expect.element(toolButton("Move")).toHaveAttribute("aria-pressed", "true");
  });

  it("enables every whiteboard tool", async () => {
    await setup();
    await expect.element(toolButton("Wireframe block")).toBeEnabled();
    await expect.element(toolButton("Freehand")).toBeEnabled();
    await expect.element(toolButton("Image")).toBeEnabled();
    await expect.element(toolButton("Hand")).toBeEnabled();
    await expect.element(toolButton("Frame (new page)")).toBeEnabled();
    await expect.element(toolButton("Section")).toBeEnabled();
  });

  it("switches tools with V and H, and a click on the button", async () => {
    const { tools } = await setup();
    key("KeyH");
    await expect.element(toolButton("Hand")).toHaveAttribute("aria-pressed", "true");
    expect(tools.getSnapshot()).toBe("hand");
    expect(document.querySelector(".cv")?.getAttribute("data-tool")).toBe("hand");
    key("KeyV");
    await expect.element(toolButton("Move")).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector(".cv")?.getAttribute("data-tool")).toBeNull();
    await toolButton("Hand").click();
    expect(tools.getSnapshot()).toBe("hand");
  });

  it("switches every tool by its key and goes back to the select tool on Esc", async () => {
    const { tools } = await setup();
    key("KeyW");
    expect(tools.getSnapshot()).toBe("wire");
    key("KeyP");
    expect(tools.getSnapshot()).toBe("pen");
    key("KeyM");
    expect(tools.getSnapshot()).toBe("image");
    key("KeyC");
    expect(tools.getSnapshot()).toBe("comment");
    key("KeyF");
    expect(tools.getSnapshot()).toBe("frame");
    key("Escape");
    expect(tools.getSnapshot()).toBe("select");
    key("KeyH");
    key("Escape");
    expect(tools.getSnapshot()).toBe("select");
  });

  it("does not switch tools while typing in a text field", async () => {
    const { tools } = await setup();
    const input = notes();
    input.focus();
    key("KeyH", {}, input);
    expect(tools.getSnapshot()).toBe("select");
  });
});

describe("edit shortcuts", () => {
  it("Delete and Backspace delete the selection and keep locked nodes selected", async () => {
    const { project, selection } = await setup();
    selection.set([A, LOCKED]);
    key("Delete");
    expect(ids(project)).toEqual([B, LOCKED]);
    expect(selection.getSnapshot()).toEqual([LOCKED]);
    selection.set([B]);
    key("Backspace");
    expect(ids(project)).toEqual([LOCKED]);
    expect(selection.getSnapshot()).toEqual([]);
  });

  it("Mod+D duplicates the selection with an offset and selects the copies", async () => {
    const { project, selection } = await setup();
    selection.set([A]);
    key("KeyD", MOD);
    const all = ids(project) ?? [];
    expect(all).toHaveLength(4);
    const [copy] = selection.getSnapshot();
    expect(copy).toBe(all[3]);
    expect(nodeOf(project, copy ?? "")).toMatchObject({ name: "Home", x: 110, y: 110 });
  });

  it("Mod+G groups and Shift+Mod+G ungroups", async () => {
    const { project, selection } = await setup();
    selection.set([A, B]);
    key("KeyG", MOD);
    const [groupId] = selection.getSnapshot();
    expect(nodeOf(project, groupId ?? "")).toMatchObject({ type: "group" });
    expect(nodeOf(project, A)?.parentId).toBe(groupId);
    key("KeyG", { ...MOD, shiftKey: true });
    expect([...selection.getSnapshot()].sort()).toEqual([A, B]);
    expect(nodeOf(project, A)?.parentId).toBeUndefined();
    expect(ids(project)).toEqual([A, B, LOCKED]);
  });

  it("does nothing for viewers", async () => {
    const viewer = await setup({ readOnly: true });
    viewer.selection.set([A]);
    key("Delete");
    key("KeyD", MOD);
    expect(ids(viewer.project)).toHaveLength(3);
  });

  it("leaves Delete to a focused text field", async () => {
    const { project, selection } = await setup();
    selection.set([A]);
    const input = notes();
    input.focus();
    key("Delete", {}, input);
    expect(ids(project)).toHaveLength(3);
  });

  it("leaves the keys alone while the hand tool is active", async () => {
    const { project, selection, tools } = await setup();
    selection.set([A]);
    tools.set("hand");
    await expect.element(toolButton("Hand")).toHaveAttribute("aria-pressed", "true");
    key("Delete");
    expect(ids(project)).toHaveLength(3);
  });
});

describe("keyboard shortcuts help", () => {
  it("opens with ? and lists every registered shortcut grouped, including the mode switch", async () => {
    await setup();
    key("?", { shiftKey: true, code: "Slash" });
    const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect.element(dialog).toBeVisible();
    for (const group of ["Tools", "View", "Edit", "Arrange", "Help"]) {
      await expect.element(dialog.getByRole("heading", { name: group })).toBeVisible();
    }
    const modeRow = dialog.getByText("Classic / Focus");
    await expect.element(modeRow).toBeVisible();
    const row = modeRow.element().closest("li");
    expect(row?.textContent).toContain(IS_MAC ? "⌘\\" : "Ctrl+\\");
    for (const label of [
      "Move",
      "Hand",
      "Duplicate",
      "Delete",
      "Group",
      "Select all",
      "Align left",
    ]) {
      await expect.element(dialog.getByText(label, { exact: true }).first()).toBeVisible();
    }
  });

  it("opens from the main menu", async () => {
    await setup();
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitem", { name: /Keyboard shortcuts/ }).click();
    await expect.element(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  });
});
