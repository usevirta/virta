import {
  addPage,
  AssetId,
  BoardId,
  ComponentId,
  createComponent,
  DocId,
  ImportId,
  NodeId,
  PageId,
  projectDoc,
} from "@virta/schema";
import { addBreakpoint, addImport, createNode } from "@virta/schema/ops";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { createFrameModeStore, FrameModeContext } from "../../../canvas/frame/frame-mode";
import { FrameModeBar } from "../../../canvas/frame/FrameModeBar";
import { createSelectionStore } from "../../../canvas/selection/selection-store";
import { createSubdocPool } from "../../../collab/subdoc-pool";
import { SubdocPoolContext } from "../../../collab/usePageSource";
import { pageSourcesApi } from "../../../doc/page-sources-api";
import { createLockApi } from "../../../locks/lock-api";
import { createPageLocks } from "../../../locks/page-locks";
import { PageLocksContext } from "../../../locks/usePageLock";
import { fakeCollab, projectFixture } from "../../../test/fake-collab";
import { fakeApi, jsonResponse } from "../../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../../ui";
import { LeftPanelContext } from "../../left/left-context";
import { InspectTab } from "./InspectTab";
import type { ElementInfo } from "@virta/runtime/protocol";
import type { ProjectRole } from "@virta/schema";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");
const HTML =
  '<main class="cart" data-vid="mc8r3t2n"><acme-card data-vid="cd4r9t2a">' +
  '<h1 class="title virta-tl2y8c4r" data-vid="tl2y8c4r">Your cart</h1></acme-card></main>';
const MANAGED = ".virta-tl2y8c4r { color: #1a1a1a; padding: var(--space-3); }";
const INFO: ElementInfo = {
  vid: "tl2y8c4r",
  tag: "h1",
  attributes: [{ name: "class", value: "title virta-tl2y8c4r" }],
  text: "Your cart",
  textOnly: true,
  styles: {
    display: "block",
    "padding-top": "12px",
    "font-size": "28px",
    color: "rgb(26, 26, 26)",
  },
  rect: { x: 0, y: 0, width: 300, height: 40 },
  parent: { tag: "acme-card", display: "block", flexDirection: "row" },
  tokens: [
    { name: "--space-3", value: "12px" },
    { name: "--accent", value: "#5b3df5" },
  ],
};

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
});

async function setup(role: ProjectRole) {
  const { client, calls } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`GET ${PATH}`]: jsonResponse({ holder: null }),
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  cleanup = () => locks.stop();
  const project = projectDoc(connection.doc);
  const boardId = BoardId.parse(project.boards.ids()[0]);
  const desktop = addBreakpoint(project, { name: "Desktop", width: 1280 });
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      kind: "screen",
      sourceDocId: DocId.parse(SOURCE),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      deterministic: false,
    },
    "user",
  );
  createNode(project, boardId, {
    id: FRAME,
    type: "frame",
    name: "Cart",
    x: 0,
    y: 0,
    w: 1280,
    h: 600,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { breakpointId: desktop.id, width: 1280, height: 600 },
    clip: true,
  });
  const selection = createSelectionStore();
  selection.set([FRAME]);
  const modes = createFrameModeStore();
  const screen = await render(
    <ThemeProvider defaultTheme="light">
      <ToastProvider>
        <SubdocPoolContext value={pool}>
          <PageLocksContext value={{ locks, project, role }}>
            <LeftPanelContext
              value={{
                project,
                boards: [],
                boardId,
                onBoardChange: () => undefined,
                selection,
                readOnly: role === "viewer",
                pageOps: { projectId: PROJECT, role, project, api: pageSourcesApi(client) },
              }}
            >
              <FrameModeContext value={modes}>
                <FrameModeBar
                  project={project}
                  boardId={boardId}
                  selection={selection}
                  modes={modes}
                  enabled
                />
                <div style={{ width: 280 }}>
                  <InspectTab />
                </div>
              </FrameModeContext>
            </LeftPanelContext>
          </PageLocksContext>
        </SubdocPoolContext>
      </ToastProvider>
    </ThemeProvider>,
  );
  await expect.poll(() => collab.subdoc(SOURCE) !== undefined).toBe(true);
  const source = collab.subdoc(SOURCE)!;
  source.getText("html").insert(0, HTML);
  source.getText("managedCss").insert(0, MANAGED);
  return { screen, modes, calls, selection, project, source };
}

describe("InspectTab", () => {
  it("lets a viewer inspect an element without asking for the page lock", async () => {
    const { screen, modes, calls } = await setup("viewer");
    const picker = screen.getByRole("combobox", { name: "Element" });
    await expect.element(picker).toBeVisible();
    await expect.element(screen.getByText(/Pick an element in the frame/)).toBeVisible();

    await picker.selectOptions("h1.title · tl2y8c4r");
    expect(modes.getSnapshot()).toMatchObject({ mode: "edit", element: { vid: "tl2y8c4r" } });
    await expect.element(screen.getByTestId("inspect-vid")).toHaveTextContent("tl2y8c4r");
    await expect.element(screen.getByText(/view only/)).toBeVisible();
    await expect.element(screen.getByText("acme-card")).toBeVisible();
    await expect.element(screen.getByText("Inside a component")).toBeVisible();
    await expect
      .element(screen.getByTestId("inspect-html"))
      .toHaveTextContent('<h1 class="title">Your cart</h1>');

    // The literal color is flagged; the padding bound to a token is not.
    await expect
      .element(screen.getByTestId("inspect-unbound"))
      .toMatchTextContent(/1 value not bound to a token\. Bind color so/);

    modes.setInspected(FRAME, { vid: "tl2y8c4r", info: INFO });
    const tokens = screen.getByRole("list", { name: "Tokens used" });
    await expect.element(tokens.getByText("--space-3")).toBeVisible();
    await expect.element(tokens.getByText("--accent")).toBeVisible();
    const typography = screen.getByRole("definition").filter({ hasText: "rgb(26, 26, 26)" });
    await expect
      .element(typography.getByRole("img", { name: "Raw value, not bound to a token" }))
      .toBeVisible();
    const padding = screen.getByRole("definition").filter({ hasText: "12px" }).first();
    await expect.element(padding.getByText("--space-3")).toBeVisible();

    // Nothing asked for the lock.
    expect(calls.filter((call) => call.method === "POST" && call.url.startsWith(PATH))).toEqual([]);
  });

  it("names the library and tag of the component an element comes from", async () => {
    const { screen, project, source } = await setup("viewer");
    const html = source.getText("html");
    html.delete(0, html.length);
    html.insert(0, HTML.replaceAll("acme-card", "app-card"));
    const created = createComponent(
      project,
      { id: ComponentId.parse("comp00000001"), tag: "app-card", name: "Card" },
      {},
      "user",
    );
    expect(created.ok).toBe(true);
    const picker = screen.getByRole("combobox", { name: "Element" });
    await picker.selectOptions("h1.title · tl2y8c4r");
    const origin = screen.getByTestId("inspect-origin");
    await expect.element(origin.getByText("Card")).toBeVisible();
    await expect.element(origin.getByText("Inside <app-card> from Project library")).toBeVisible();
    await picker.selectOptions("app-card · cd4r9t2a");
    await expect
      .element(origin.getByText("Instance of <app-card> from Project library"))
      .toBeVisible();

    // A tag of an ESM import: its bundle is the library.
    addImport(project, {
      kind: "esm",
      assetId: AssetId.parse("6f9619ff-8b86-4011-b42d-00c04fc96501"),
      name: "Acme Kit",
      sha256: "a".repeat(64),
      registers: ["ext-badge"],
    });
    html.insert(html.length - "</main>".length, '<ext-badge data-vid="eb1a2b3c"></ext-badge>');
    await picker.selectOptions("ext-badge · eb1a2b3c");
    await expect.element(origin.getByText("Instance of <ext-badge> from Acme Kit")).toBeVisible();
  });

  it("reads the Tailwind utility classes of a Tailwind project like managed declarations", async () => {
    const { screen, project, source } = await setup("viewer");
    project.imports.set(
      ImportId.parse("imp000000002"),
      { kind: "tailwind", version: "4.1.0", css: '@import "tailwindcss";' },
      "system",
    );
    const html = source.getText("html");
    html.delete(0, html.length);
    html.insert(
      0,
      HTML.replace('class="title virta-tl2y8c4r"', 'class="title mt-[13px] virta-tl2y8c4r"'),
    );
    await screen.getByRole("combobox", { name: "Element" }).selectOptions("h1.title · tl2y8c4r");
    await expect
      .element(screen.getByTestId("inspect-unbound"))
      .toMatchTextContent(/2 values not bound to tokens\. Bind color, margin-top so/);
  });

  it("asks for a frame when no single frame is selected", async () => {
    const { screen, selection } = await setup("editor");
    await expect.element(screen.getByRole("combobox", { name: "Element" })).toBeVisible();
    selection.set([]);
    await expect.element(screen.getByText("Nothing to inspect")).toBeVisible();
  });
});
