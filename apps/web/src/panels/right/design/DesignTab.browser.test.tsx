import { addPage, BoardId, DocId, NodeId, PageId, projectDoc } from "@virta/schema";
import { addBreakpoint, createNode } from "@virta/schema/ops";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { createFrameModeStore, FrameModeContext } from "../../../canvas/frame/frame-mode";
import { createSelectionStore } from "../../../canvas/selection/selection-store";
import { createSubdocPool } from "../../../collab/subdoc-pool";
import { SubdocPoolContext } from "../../../collab/usePageSource";
import { pageSourcesApi } from "../../../doc/page-sources-api";
import { createLockApi } from "../../../locks/lock-api";
import { createPageLocks } from "../../../locks/page-locks";
import { PageLocksContext } from "../../../locks/usePageLock";
import { fakeCollab, projectFixture } from "../../../test/fake-collab";
import { fakeApi, jsonResponse, type FakeResponse } from "../../../test/fake-fetch";
import { Button, Section, ThemeProvider, ToastProvider } from "../../../ui";
import { LeftPanelContext } from "../../left/left-context";
import {
  defineDesignSection,
  removeDesignSection,
  type DesignSectionProps,
} from "./design-sections";
import { DesignTab } from "./DesignTab";
import type { ApplyResult } from "../../../editor/visual/apply";
import type { ElementInfo } from "@virta/runtime/protocol";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PATH = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const SINCE = "2026-10-07T10:00:00.000Z";
const GRANT = { actorId: ME, actorKind: "user", actorName: "Gabry", since: SINCE, token: "t" };
const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");
const HTML =
  '<main class="cart" data-vid="mc8r3t2n"><section class="items" data-vid="it4m9s1q">' +
  '<h1 class="title" data-vid="tl2y8c4r">Your cart</h1></section></main>';
const TITLE = { vid: "tl2y8c4r", tag: "h1", rect: { x: 0, y: 0, width: 300, height: 40 } };
const INFO: ElementInfo = {
  vid: "tl2y8c4r",
  tag: "h1",
  attributes: [{ name: "class", value: "title" }],
  text: "Your cart",
  textOnly: true,
  styles: { display: "block", "font-size": "28px" },
  rect: { x: 0, y: 0, width: 300, height: 40 },
  parent: { tag: "section", display: "flex", flexDirection: "column" },
};

/** What the fixture panel's last edit returned. */
let lastResult: ApplyResult | null = null;

/** A property panel as M2-04..09 build them: reads the selection, writes through `apply`. */
function FixturePanel({ element }: DesignSectionProps) {
  return (
    <Section title="Fixture" data-testid="fixture-panel">
      <p data-testid="fixture-computed">{element.computed?.styles.display ?? "unknown"}</p>
      <p data-testid="fixture-parent">{element.computed?.parent?.display ?? "unknown"}</p>
      <p data-testid="fixture-declared">{element.declarations?.["font-size"] ?? "none"}</p>
      <Button
        disabled={!element.editable}
        onClick={() => {
          lastResult = element.apply({ type: "style", decls: { "font-size": "32px" } });
        }}
      >
        Make bigger
      </Button>
    </Section>
  );
}

async function setup(lockRoutes: Record<string, FakeResponse>) {
  const { client } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`DELETE ${PATH}`]: jsonResponse({ released: true }),
    [`POST ${PATH}/heartbeat`]: jsonResponse(GRANT),
    ...lockRoutes,
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  const project = projectDoc(connection.doc);
  const boardId = BoardId.parse(project.boards.ids()[0]);
  const mobile = addBreakpoint(project, { name: "Mobile", width: 390 });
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
    w: 390,
    h: 600,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { breakpointId: mobile.id, width: 390, height: 600 },
    clip: true,
  });
  const selection = createSelectionStore();
  selection.set([FRAME]);
  const modes = createFrameModeStore();
  const screen = await render(
    <ThemeProvider defaultTheme="light">
      <ToastProvider>
        <SubdocPoolContext value={pool}>
          <PageLocksContext value={{ locks, project }}>
            <LeftPanelContext
              value={{
                project,
                boards: [],
                boardId,
                onBoardChange: () => undefined,
                selection,
                readOnly: false,
                pageOps: {
                  projectId: PROJECT,
                  role: "editor",
                  project,
                  api: pageSourcesApi(client),
                },
              }}
            >
              <FrameModeContext value={modes}>
                <div style={{ width: 320 }}>
                  <DesignTab />
                </div>
              </FrameModeContext>
            </LeftPanelContext>
          </PageLocksContext>
        </SubdocPoolContext>
      </ToastProvider>
    </ThemeProvider>,
  );
  const source = () => {
    const doc = collab.subdoc(SOURCE);
    if (!doc) throw new Error("source not open");
    return doc;
  };
  /** Enters edit mode and waits for the page source to open. */
  const edit = async () => {
    modes.enter(FRAME, "edit");
    await expect.poll(() => collab.subdoc(SOURCE) !== undefined).toBe(true);
  };
  return { screen, locks, modes, source, edit };
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  removeDesignSection("fixture");
  lastResult = null;
});

describe("DesignTab", () => {
  it("shows the panels for the selected element and hides them when it is deselected", async () => {
    defineDesignSection({ id: "fixture", order: 10, component: FixturePanel });
    const { screen, locks, modes, source, edit } = await setup({
      [`POST ${PATH}`]: jsonResponse(GRANT),
    });
    cleanup = () => locks.stop();
    // Board mode: the frame's own properties.
    await expect.element(screen.getByTestId("fixture-panel")).not.toBeInTheDocument();

    await edit();
    await expect.element(screen.getByTestId("design-pick")).toBeVisible();
    source().getText("html").insert(0, HTML);

    modes.selectElement(FRAME, TITLE);
    await expect.element(screen.getByTestId("fixture-panel")).toBeVisible();
    await expect.element(screen.getByTestId("design-element-vid")).toHaveTextContent("tl2y8c4r");
    await expect.element(screen.getByText("Locked by you")).toBeVisible();
    const breakpointText = () => screen.getByTestId("design-breakpoint").element().textContent;
    await expect.poll(breakpointText).toBe("Styles apply to Mobile@media (max-width: 390px)");
    await expect.element(screen.getByRole("button", { name: "Select main.cart" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Select section.items" }))
      .toBeVisible();
    // Computed values arrive from the frame's runtime.
    await expect.element(screen.getByTestId("fixture-computed")).toHaveTextContent("unknown");
    modes.setInspected(FRAME, { vid: "tl2y8c4r", info: INFO });
    await expect.element(screen.getByTestId("fixture-computed")).toHaveTextContent("block");
    await expect.element(screen.getByTestId("fixture-parent")).toHaveTextContent("flex");

    // A panel edit lands in managedCss at the frame's breakpoint, and reads back as declared.
    await screen.getByRole("button", { name: "Make bigger" }).click();
    expect(lastResult).toEqual({ status: "applied" });
    expect(source().getText("managedCss").toJSON()).toContain("@media (max-width: 390px)");
    expect(source().getText("html").toJSON()).toContain('class="title virta-tl2y8c4r"');
    await expect.element(screen.getByTestId("fixture-declared")).toHaveTextContent("32px");

    // Breadcrumbs select an ancestor.
    await screen.getByRole("button", { name: "Select section.items" }).click();
    expect(modes.getSnapshot().element?.vid).toBe("it4m9s1q");

    modes.selectElement(FRAME, null);
    await expect.element(screen.getByTestId("fixture-panel")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("design-pick")).toBeVisible();
    modes.exit();
    await expect.element(screen.getByTestId("design-pick")).not.toBeInTheDocument();
  });

  it("is view only, and writes nothing, while someone else holds the lock", async () => {
    defineDesignSection({ id: "fixture", order: 10, component: FixturePanel });
    const locked = () =>
      jsonResponse(
        {
          error: {
            code: "locked",
            message: "Locked",
            details: { holder: "Maya Lin", since: SINCE },
          },
        },
        { status: 423 },
      );
    const { screen, locks, modes, source, edit } = await setup({
      [`POST ${PATH}`]: locked,
      [`GET ${PATH}`]: jsonResponse({
        holder: {
          actorId: "22222222-2222-4222-8222-222222222222",
          actorKind: "user",
          actorName: "Maya Lin",
          since: SINCE,
        },
      }),
    });
    cleanup = () => locks.stop();
    await edit();
    await expect.element(screen.getByTestId("design-pick")).toBeVisible();
    source().getText("html").insert(0, HTML);
    modes.selectElement(FRAME, TITLE);
    await expect.element(screen.getByText("View only")).toBeVisible();
    await expect.element(screen.getByText(/Maya Lin holds the lock on this page/)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Make bigger" })).toBeDisabled();
    expect(source().getText("managedCss").toJSON()).toBe("");
  });

  it("explains that an element created by page script cannot be edited", async () => {
    defineDesignSection({ id: "fixture", order: 10, component: FixturePanel });
    const { screen, locks, modes } = await setup({ [`POST ${PATH}`]: jsonResponse(GRANT) });
    cleanup = () => locks.stop();
    modes.enter(FRAME, "edit");
    modes.selectElement(FRAME, { ...TITLE, vid: null, tag: "div" });
    await expect.element(screen.getByText(/created by page script/i)).toBeVisible();
    await expect.element(screen.getByTestId("fixture-panel")).not.toBeInTheDocument();
  });
});
