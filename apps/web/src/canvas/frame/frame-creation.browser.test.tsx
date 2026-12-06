import { addPage, DocId, PageId, type ProjectDocAccessor } from "@virta/schema";
import { type PageOpsContext } from "@virta/schema/ops";
import { readFrameNode } from "@virta/schema/ops";
import { BOARD, DESKTOP, emptyProject, MOBILE, TABLET } from "@virta/schema/ops/test-utils";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { setPageDrag } from "../../doc/page-drag";
import { Shell } from "../../shell/Shell";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import { ThemeProvider, ToastProvider } from "../../ui";
import { createCameraStore } from "../camera";
import { createSelectionStore } from "../selection/selection-store";
import { FrameToolLayer } from "../tools/FrameToolLayer";
import { useActiveTool, useToolShortcuts } from "../tools/tool-hooks";
import { createToolStore, type ToolStore } from "../tools/tool-store";
import { Viewport } from "../Viewport";
import { FrameDropLayer } from "./FrameDropLayer";
import type { SelectionStore } from "../selection/selection-store";

const PROJECT_ID = "6f1c1b7e-3c55-4a8e-9a43-1b2f0f6f1a10";
const PAGE = PageId.parse("page00000001");

type Gate = { release: () => void };

function Editor({
  project,
  selection,
  tools,
  pageOps,
  readOnly,
}: {
  project: ProjectDocAccessor;
  selection: SelectionStore;
  tools: ToolStore;
  pageOps: PageOpsContext;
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
    >
      <Viewport
        camera={createCameraStore({ x: 0, y: 0, zoom: 1 })}
        overlay={
          <>
            <FrameDropLayer
              project={project}
              boardId={BOARD}
              selection={selection}
              pageOps={pageOps}
              readOnly={readOnly}
            />
            <FrameToolLayer
              project={project}
              boardId={BOARD}
              selection={selection}
              tools={tools}
              pageOps={pageOps}
              active={tool === "frame"}
            />
          </>
        }
      />
    </Shell>
  );
}

async function setup(options: { readOnly?: boolean; gated?: boolean } = {}) {
  const project = emptyProject([DESKTOP, TABLET, MOBILE]);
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
  const gate: Gate = { release: () => undefined };
  const create = () =>
    options.gated
      ? new Promise<DocId>((resolve) => {
          gate.release = () => {
            resolve(DocId.parse(crypto.randomUUID()));
          };
        })
      : Promise.resolve(DocId.parse(crypto.randomUUID()));
  const pageOps: PageOpsContext = {
    projectId: PROJECT_ID,
    role: "editor",
    project,
    api: { create, duplicate: create },
  };
  const selection = createSelectionStore();
  const tools = createToolStore();
  await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: "classic", theme: "light" }}>
          <MemoryRouter>
            <Editor
              project={project}
              selection={selection}
              tools={tools}
              pageOps={pageOps}
              readOnly={options.readOnly ?? false}
            />
          </MemoryRouter>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  await expect.poll(() => document.querySelector(".cv")).not.toBeNull();
  return { project, selection, tools, gate };
}

const canvas = () => {
  const root = document.querySelector(".cv");
  if (!root) throw new Error("No canvas");
  return root;
};

const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");

/** Drops a page payload on the canvas at a point relative to its top-left corner. */
function dropPage(at: { x: number; y: number }, projectId = PROJECT_ID) {
  const origin = canvas().getBoundingClientRect();
  const dataTransfer = new DataTransfer();
  setPageDrag(dataTransfer, { pageId: PAGE, projectId });
  const init = { bubbles: true, cancelable: true, dataTransfer };
  const point = { clientX: origin.left + at.x, clientY: origin.top + at.y };
  const over = new DragEvent("dragover", { ...init, ...point });
  canvas().dispatchEvent(over);
  canvas().dispatchEvent(new DragEvent("drop", { ...init, ...point }));
  return over;
}

/** One pointer event on the frame tool surface; waits a frame so React has rendered the effect. */
async function pointer(type: string, at: { x: number; y: number }) {
  const origin = canvas().getBoundingClientRect();
  const target = document.querySelector(".ftl--active");
  if (!target) throw new Error("The frame tool is not active");
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      clientX: origin.left + at.x,
      clientY: origin.top + at.y,
    }),
  );
  await new Promise((resolve) => requestAnimationFrame(resolve));
}

describe("dropping a page on the board", () => {
  it("creates a frame at the drop point with the default breakpoint and selects it", async () => {
    const { project, selection } = await setup();

    const over = dropPage({ x: 200, y: 120 });

    expect(over.defaultPrevented).toBe(true);
    const ids = nodes(project)?.ids() ?? [];
    expect(ids).toHaveLength(1);
    const frame = readFrameNode(project, BOARD, ids[0] as never);
    expect(frame).toMatchObject({
      pageId: PAGE,
      x: 200,
      y: 120,
      w: 1440,
      viewport: { breakpointId: "desktop", width: 1440, height: "auto" },
    });
    expect(selection.getSnapshot()).toEqual(ids);
  });

  it("ignores pages of another project", async () => {
    const other = await setup();
    dropPage({ x: 10, y: 10 }, "another-project");
    expect(nodes(other.project)?.ids()).toHaveLength(0);
  });

  it("does nothing for a viewer", async () => {
    const { project } = await setup({ readOnly: true });
    const over = dropPage({ x: 10, y: 10 });
    expect(over.defaultPrevented).toBe(false);
    expect(nodes(project)?.ids()).toHaveLength(0);
  });
});

describe("frame tool", () => {
  const press = (code: string) => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: code.slice(3).toLowerCase(), code, bubbles: true }),
    );
  };

  it("creates a new page and a frame of the dragged size, showing a placeholder meanwhile", async () => {
    const { project, selection, tools, gate } = await setup({ gated: true });

    press("KeyF");
    expect(tools.getSnapshot()).toBe("frame");
    await expect.poll(() => document.querySelector(".ftl--active")).not.toBeNull();
    await pointer("pointerdown", { x: 100, y: 80 });
    await pointer("pointermove", { x: 460, y: 380 });
    await expect.element(page.getByText("360 × 300")).toBeVisible();
    await pointer("pointerup", { x: 460, y: 380 });

    // The API has not answered: a placeholder stands in, the tool is already back on select.
    await expect.element(page.getByRole("status")).toHaveTextContent("Creating page");
    expect(tools.getSnapshot()).toBe("select");
    expect(nodes(project)?.ids()).toHaveLength(0);

    gate.release();
    await expect.poll(() => nodes(project)?.ids().length).toBe(1);
    await expect.element(page.getByRole("status")).not.toBeInTheDocument();
    const id = nodes(project)?.ids()[0];
    const frame = readFrameNode(project, BOARD, id as never);
    expect(frame).toMatchObject({
      x: 100,
      y: 80,
      w: 360,
      h: 300,
      viewport: { width: 360, height: 300 },
    });
    expect(project.pages.ids()).toHaveLength(2);
    expect(project.pages.get(frame?.pageId as never)).toMatchObject({ name: "Page 2" });
    expect(selection.getSnapshot()).toEqual([id]);
  });

  it("makes a default-breakpoint frame from a click and cancels with Esc", async () => {
    const { project, tools } = await setup();
    press("KeyF");
    await expect.poll(() => document.querySelector(".ftl--active")).not.toBeNull();
    await pointer("pointerdown", { x: 50, y: 50 });
    await pointer("pointerup", { x: 50, y: 50 });
    await expect.poll(() => nodes(project)?.ids().length).toBe(1);
    const id = nodes(project)?.ids()[0];
    expect(readFrameNode(project, BOARD, id as never)).toMatchObject({ w: 1440, x: 50, y: 50 });

    press("KeyF");
    await expect.poll(() => document.querySelector(".ftl--active")).not.toBeNull();
    await pointer("pointerdown", { x: 10, y: 10 });
    await pointer("pointermove", { x: 300, y: 300 });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape" }));
    expect(tools.getSnapshot()).toBe("select");
    await expect.poll(() => document.querySelector(".ftl-box")).toBeNull();
    expect(nodes(project)?.ids()).toHaveLength(1);
  });
});
