import { addPage, BoardId, DocId, NodeId, PageId, projectDoc } from "@virta/schema";
import { createNode } from "@virta/schema/ops";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { createFrameModeStore, FrameModeContext } from "../../canvas/frame/frame-mode";
import { createSelectionStore } from "../../canvas/selection/selection-store";
import { createSubdocPool } from "../../collab/subdoc-pool";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { pageSourcesApi } from "../../doc/page-sources-api";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { fakeApi } from "../../test/fake-fetch";
import { LayersTree } from "./LayersTree";
import { LeftPanelContext } from "./left-context";

const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");
const HTML =
  '<main data-vid="mc8r3t2n"><section class="hero virta-se1e2e3e" data-vid="se1e2e3e">' +
  '<h1 data-vid="h1a2b3c4">Fresh   coffee, every morning at seven</h1></section>' +
  '<p data-vid="pa1b2c3d">Hello</p></main><footer data-vid="ft1f2f3f"></footer>';

async function setup() {
  const { client } = fakeApi({});
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const project = projectDoc(connection.doc);
  const boardId = BoardId.parse(project.boards.ids()[0]);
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
    w: 640,
    h: 400,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { width: 640, height: 400 },
    clip: true,
  });
  const modes = createFrameModeStore();
  const screen = await render(
    <SubdocPoolContext value={pool}>
      <LeftPanelContext
        value={{
          project,
          boards: [],
          boardId,
          onBoardChange: () => undefined,
          selection: createSelectionStore(),
          readOnly: false,
          pageOps: { projectId: "p-1", role: "editor", project, api: pageSourcesApi(client) },
        }}
      >
        <FrameModeContext value={modes}>
          <div style={{ width: 280, height: 600, display: "flex" }}>
            <LayersTree />
          </div>
        </FrameModeContext>
      </LeftPanelContext>
    </SubdocPoolContext>,
  );
  const edit = async () => {
    modes.enter(FRAME, "edit");
    await expect.poll(() => collab.subdoc(SOURCE) !== undefined).toBe(true);
    collab.subdoc(SOURCE)!.getText("html").insert(0, HTML);
  };
  const row = (label: string) => screen.getByRole("treeitem", { name: label, exact: true });
  const selected = () => modes.getSnapshot().element?.vid ?? null;
  return { screen, modes, edit, row, selected };
}

describe("PageDomTree", () => {
  it("lists the page elements under the frame only while it is in edit mode", async () => {
    const { screen, modes, edit, row } = await setup();
    await expect.element(row("Cart")).toBeVisible();
    expect(screen.getByRole("treeitem").elements()).toHaveLength(1);
    await edit();
    await expect.element(row("main")).toBeVisible();
    await expect.element(row("section.hero")).toBeVisible();
    await expect.element(row("p “Hello”")).toBeVisible();
    await expect.element(row("footer")).toBeVisible();
    // Below the top level, elements start closed.
    await expect.element(row("h1 “Fresh coffee, every morn…”")).not.toBeInTheDocument();
    await expect.element(row("main")).toHaveAttribute("aria-level", "2");
    await expect.element(row("section.hero")).toHaveAttribute("aria-level", "3");
    modes.exit();
    await expect.element(row("main")).not.toBeInTheDocument();
  });

  it("selects the element in the frame from its row, by click and by keyboard", async () => {
    const { edit, row, selected } = await setup();
    await edit();
    await row("p “Hello”").click();
    expect(selected()).toBe("pa1b2c3d");
    await expect.element(row("p “Hello”")).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowUp}");
    await userEvent.keyboard("{Enter}");
    expect(selected()).toBe("se1e2e3e");
  });

  it("follows the frame selection, opening the ancestors of the selected element", async () => {
    const { modes, edit, row } = await setup();
    await edit();
    modes.selectElement(FRAME, {
      vid: "h1a2b3c4",
      tag: "h1",
      rect: { x: 0, y: 0, width: 10, height: 10 },
    });
    await expect
      .element(row("h1 “Fresh coffee, every morn…”"))
      .toHaveAttribute("aria-selected", "true");
    await row("section.hero").getByRole("button", { includeHidden: true }).click();
    await expect.element(row("h1 “Fresh coffee, every morn…”")).not.toBeInTheDocument();
  });
});
