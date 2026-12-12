import {
  addPage,
  AssetId,
  BoardId,
  ComponentId,
  createComponent,
  DocId,
  NodeId,
  PageId,
  projectDoc,
  readComponents,
  type ProjectDocAccessor,
} from "@virta/schema";
import { addImport, createNode } from "@virta/schema/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";
import * as Y from "yjs";
import { ApiProvider } from "../../../app/api-context";
import { createFrameModeStore, FrameModeContext } from "../../../canvas/frame/frame-mode";
import { createSelectionStore } from "../../../canvas/selection/selection-store";
import { createSubdocPool } from "../../../collab/subdoc-pool";
import { ProjectDocIdContext, SubdocPoolContext } from "../../../collab/usePageSource";
import { pageSourcesApi } from "../../../doc/page-sources-api";
import { InstanceDropLayer } from "../../../editor/visual/InstanceDropLayer";
// Defines the imports dialog an external library heading opens.
import "../../../features/imports/ImportsPanel";
import { createLockApi } from "../../../locks/lock-api";
import { createPageLocks } from "../../../locks/page-locks";
import { PageLocksContext } from "../../../locks/usePageLock";
import { setPanelController, type PanelDef } from "../../../shell/panels/registry";
import { fakeCollab, projectFixture } from "../../../test/fake-collab";
import { fakeApi, jsonResponse, type FakeResponse } from "../../../test/fake-fetch";
import { ThemeProvider, ToastProvider } from "../../../ui";
import { LeftPanelContext } from "../left-context";
import { ComponentsPanel, DOUBLE_CLICK_MS } from "./ComponentsPanel";
import { MAX_LIVE_FRAMES } from "./frame-slots";

// Thumbnails are not rendered here: no frame environment.
vi.mock("../../../canvas/frame/frame-env", () => ({ useFrameEnv: () => null }));

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PROJECT_DOC = DocId.parse("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
const SOURCE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const LOCK = `/projects/${PROJECT}/locks/${SOURCE}`;
const ME = "11111111-1111-4111-8111-111111111111";
const GRANT = {
  actorId: ME,
  actorKind: "user",
  actorName: "Gabry",
  since: "2026-10-07T10:00:00.000Z",
  token: "t",
};
const PAGE = PageId.parse("page00000001");
const FRAME = NodeId.parse("frame0000001");
const BUTTON = ComponentId.parse("comp00000001");
const HTML = '<main data-vid="mc8r3t2n"><p data-vid="pa1b2c3d">Hi</p></main>';

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  setPanelController(null);
});

function addComponents(project: ProjectDocAccessor) {
  const add = (id: string, tag: string, name: string, category?: string) => {
    const result = createComponent(
      project,
      {
        id: ComponentId.parse(id),
        tag,
        name,
        ...(category === undefined ? {} : { category }),
        ...(id === BUTTON
          ? {
              props: [{ name: "label", type: "string" as const, default: "Place order" }],
              slots: [{ name: "icon" }],
              variants: [{ name: "size", values: ["md", "lg"] }],
            }
          : {}),
      },
      {},
      "user",
    );
    expect(result.ok).toBe(true);
  };
  add(BUTTON, "app-button", "Button", "Actions");
  add("comp00000002", "app-badge", "Badge", "Display");
  add("comp00000003", "app-summary", "Order summary", "Checkout");
}

const SINCE = "2026-10-07T10:00:00.000Z";
const LOCKED_ROUTES: Record<string, FakeResponse> = {
  [`POST ${LOCK}`]: () =>
    jsonResponse(
      {
        error: {
          code: "locked",
          message: "Locked",
          details: { holder: "Maya Lin", since: SINCE },
        },
      },
      { status: 423 },
    ),
  [`GET ${LOCK}`]: () =>
    jsonResponse({
      holder: {
        actorId: "22222222-2222-4222-8222-222222222222",
        actorKind: "user",
        actorName: "Maya Lin",
        since: SINCE,
      },
    }),
};

type Options = {
  role?: "editor" | "viewer";
  routes?: Record<string, FakeResponse>;
  /** Extra components, to overflow the live thumbnails. */
  extra?: number;
  /** A peer created a component with the badge's tag at the same time. */
  conflict?: boolean;
  /** An ESM import registering <ext-badge> (M5-15). */
  external?: boolean;
};

/** Where the page elements render in the frame (document pixels), for the drop layer. */
const RECTS = {
  mc8r3t2n: [{ x: 0, y: 0, width: 400, height: 300 }],
  pa1b2c3d: [{ x: 10, y: 10, width: 200, height: 30 }],
};

async function setup({
  role = "editor",
  routes = {},
  extra = 0,
  conflict = false,
  external = false,
}: Options = {}) {
  const counts = vi.fn(() => jsonResponse({ [BUTTON]: 6, comp00000002: 2, comp00000003: 2 }));
  const { client, calls } = fakeApi({
    [`GET /projects/${PROJECT}/locks`]: jsonResponse({ locks: [] }),
    [`POST ${LOCK}`]: jsonResponse(GRANT),
    [`POST ${LOCK}/heartbeat`]: jsonResponse(GRANT),
    [`DELETE ${LOCK}`]: jsonResponse({ released: true }),
    [`GET /projects/${PROJECT}/components/instance-counts`]: counts,
    [`POST /projects/${PROJECT}/components`]: jsonResponse(
      { sourceDocId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      { status: 201 },
    ),
    ...routes,
  });
  const collab = fakeCollab(projectFixture(), { status: "synced" });
  const connection = collab.connect();
  const pool = createSubdocPool(connection.openSubdoc, { graceMs: 50 });
  const locks = createPageLocks({ api: createLockApi(client, PROJECT), selfId: ME });
  locks.start();
  cleanup = () => locks.stop();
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
    w: 400,
    h: 300,
    rotation: 0,
    locked: false,
    pageId: PAGE,
    snapshotId: null,
    viewport: { width: 400, height: 300 },
    clip: true,
  });
  // The peer starts from the same state, then adds its own badge before seeing ours.
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(connection.doc));
  addComponents(project);
  for (let index = 0; index < extra; index += 1) {
    const result = createComponent(
      project,
      {
        id: ComponentId.parse(`comp1${String(index).padStart(7, "0")}`),
        tag: `app-extra-${index}`,
        name: `Extra ${index}`,
        category: "Extra",
      },
      {},
      "user",
    );
    expect(result.ok).toBe(true);
  }
  if (conflict) {
    const copy = createComponent(
      projectDoc(peer),
      { id: ComponentId.parse("comp00000009"), tag: "app-badge", name: "Badge copy" },
      {},
      "user",
    );
    expect(copy.ok).toBe(true);
    Y.applyUpdate(connection.doc, Y.encodeStateAsUpdate(peer));
  }
  if (external) {
    addImport(project, {
      kind: "esm",
      assetId: AssetId.parse("6f9619ff-8b86-4011-b42d-00c04fc96501"),
      name: "Kit",
      sha256: "a".repeat(64),
      registers: ["ext-badge"],
    });
  }
  const opened: [string, unknown][] = [];
  setPanelController({
    open: (def: PanelDef, params: unknown) => opened.push([def.id, params]),
    close: () => undefined,
    isOpen: () => false,
  });
  const modes = createFrameModeStore();
  const screen = await render(
    <ThemeProvider defaultTheme="light">
      <ToastProvider>
        <ApiProvider client={client}>
          <SubdocPoolContext value={pool}>
            <ProjectDocIdContext value={PROJECT_DOC}>
              <PageLocksContext value={{ locks, project }}>
                <LeftPanelContext
                  value={{
                    project,
                    boards: [],
                    boardId,
                    onBoardChange: () => undefined,
                    selection: createSelectionStore(),
                    readOnly: role === "viewer",
                    pageOps: {
                      projectId: PROJECT,
                      role,
                      project,
                      api: pageSourcesApi(client),
                    },
                  }}
                >
                  <FrameModeContext value={modes}>
                    <div style={{ width: 280 }}>
                      <ComponentsPanel />
                    </div>
                    <div style={{ position: "relative", width: 400, height: 300 }}>
                      <InstanceDropLayer
                        frameId={FRAME}
                        project={project}
                        sourceDocId={SOURCE}
                        rects={RECTS}
                      />
                    </div>
                  </FrameModeContext>
                </LeftPanelContext>
              </PageLocksContext>
            </ProjectDocIdContext>
          </SubdocPoolContext>
        </ApiProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  const cards = () =>
    [...document.querySelectorAll(".cp-comp__name")].map((name) => name.textContent);
  /** Enters edit mode on the frame with the page source written and `vid` selected. */
  const select = async (vid: string, tag: string) => {
    modes.enter(FRAME, "edit");
    await expect.poll(() => collab.subdoc(SOURCE) !== undefined).toBe(true);
    collab.subdoc(SOURCE)!.getText("html").insert(0, HTML);
    modes.selectElement(FRAME, { vid, tag, rect: { x: 0, y: 0, width: 100, height: 20 } });
  };
  const html = () => collab.subdoc(SOURCE)?.getText("html").toJSON() ?? "";
  const countCalls = () => counts.mock.calls.length;
  /** Resolves once this tab holds the page lock: a click then inserts. */
  const lockHeld = async () => {
    const lease = locks.watch(SOURCE);
    try {
      await expect.poll(() => lease.lock.getSnapshot().status).toBe("held");
    } finally {
      lease.release();
    }
  };
  return { screen, project, modes, cards, select, html, opened, calls, countCalls, lockHeld };
}

/** Clicks `card` until `done` (the lock may still be on its way), never twice in a double-click. */
async function clickUntil(click: () => Promise<void>, done: () => boolean) {
  let last = 0;
  await expect
    .poll(
      async () => {
        if (!done() && Date.now() - last > DOUBLE_CLICK_MS * 2) {
          last = Date.now();
          await click();
        }
        return done();
      },
      { timeout: 8000 },
    )
    .toBe(true);
}

describe("ComponentsPanel", () => {
  it("lists the library by category and filters it as the search is typed", async () => {
    const { screen, cards, countCalls } = await setup();
    await expect.element(screen.getByText("Project library")).toBeVisible();
    expect(cards()).toEqual(["Button", "Order summary", "Badge"]);
    await expect.element(screen.getByText("6 uses")).toBeVisible();
    await expect.element(screen.getByText("2 uses").first()).toBeVisible();
    // One batch count for the whole panel.
    expect(countCalls()).toBe(1);
    const search = screen.getByRole("searchbox", { name: "Search components" });
    await search.fill("bad");
    await expect.poll(cards).toEqual(["Badge"]);
    await search.fill("checkout");
    await expect.poll(cards).toEqual(["Order summary"]);
    await search.fill("app-butt");
    await expect.poll(cards).toEqual(["Button"]);
    await search.fill("nothing like it");
    await expect.element(screen.getByText("No components found")).toBeVisible();
  });

  it("inserts an instance into the selected element, selects it and counts again", async () => {
    const { screen, modes, select, html, countCalls } = await setup();
    const card = screen.getByRole("button", { name: "Insert Button" });
    await card.click();
    await expect
      .element(
        screen.getByText("Select an element in a frame (double-click a frame) to insert “Button”"),
      )
      .toBeVisible();
    await select("pa1b2c3d", "p");
    await expect.poll(() => html()).toBe(HTML);
    // The selection holds the lock once the source is writable.
    await clickUntil(
      () => card.click(),
      () => html() !== HTML,
    );
    expect(html()).toMatch(
      /<p data-vid="pa1b2c3d">Hi<app-button data-vid="(\w+)" size="md" label="Place order"><span data-vid="\w+" slot="icon">icon<\/span><\/app-button><\/p>/,
    );
    const created = /<app-button data-vid="(\w+)"/.exec(html())![1];
    await expect.poll(() => modes.getSnapshot().element?.vid).toBe(created);
    await expect.poll(countCalls, { timeout: 3000 }).toBe(2);
  });

  it("inserts a component dragged into a frame into the element under the pointer", async () => {
    const { screen, modes, select, html, countCalls } = await setup();
    await select("mc8r3t2n", "main");
    await expect.poll(() => html()).toBe(HTML);
    const card = screen.getByRole("button", { name: "Insert Badge" }).element();
    const drop = () => {
      const transfer = new DataTransfer();
      card.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: transfer }));
      const layer = document.querySelector("[data-testid=instance-drop]");
      if (!layer) throw new Error("no drop layer while dragging");
      const box = layer.getBoundingClientRect();
      // Over the paragraph (10..210 x 10..40 in the frame).
      const at = { clientX: box.left + 50, clientY: box.top + 20 };
      layer.dispatchEvent(
        new DragEvent("dragover", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          ...at,
        }),
      );
      layer.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, ...at }),
      );
      card.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: transfer }));
      return Promise.resolve();
    };
    // The lock may still be on its way: drop again until it lands.
    await clickUntil(drop, () => html() !== HTML);
    expect(html()).toMatch(/<p data-vid="pa1b2c3d">Hi<app-badge data-vid="\w+"><\/app-badge><\/p>/);
    const created = /<app-badge data-vid="(\w+)"/.exec(html())![1];
    await expect.poll(() => modes.getSnapshot().element?.vid).toBe(created);
    expect(document.querySelector("[data-testid=instance-drop]")).toBeNull();
    expect(countCalls()).toBeGreaterThanOrEqual(1);
  });

  it("inserts into the element selected at the click, not when the delay ends", async () => {
    const { screen, modes, select, html, lockHeld } = await setup();
    await select("pa1b2c3d", "p");
    await expect.poll(() => html()).toBe(HTML);
    const card = screen.getByRole("button", { name: "Insert Badge" });
    // One click once the lock is held, so no earlier click can still be waiting to insert.
    await lockHeld();
    await card.click();
    await expect.poll(() => html()).not.toBe(HTML);
    const first = html();
    expect(first).toMatch(/<p data-vid="pa1b2c3d">Hi<app-badge data-vid="\w+"><\/app-badge><\/p>/);
    // The insert selects the new instance: wait for that before selecting the paragraph again.
    const created = /<app-badge data-vid="(\w+)"/.exec(first)![1];
    await expect.poll(() => modes.getSnapshot().element?.vid).toBe(created);
    modes.selectElement(FRAME, {
      vid: "pa1b2c3d",
      tag: "p",
      rect: { x: 0, y: 0, width: 1, height: 1 },
    });
    await new Promise((resolve) => setTimeout(resolve, DOUBLE_CLICK_MS + 100));
    // Click with the paragraph selected, then select main before the delay ends.
    await card.click();
    modes.selectElement(FRAME, {
      vid: "mc8r3t2n",
      tag: "main",
      rect: { x: 0, y: 0, width: 1, height: 1 },
    });
    await expect.poll(() => (html().match(/<app-badge /g) ?? []).length, { timeout: 3000 }).toBe(2);
    expect(html()).toMatch(
      /<p data-vid="pa1b2c3d">Hi<app-badge data-vid="\w+"><\/app-badge><app-badge data-vid="\w+"><\/app-badge><\/p><\/main>/,
    );
  });

  it("opens the editor on double-click without inserting", async () => {
    const { screen, select, html, opened } = await setup();
    await select("pa1b2c3d", "p");
    await expect.poll(() => html()).toBe(HTML);
    await screen.getByRole("button", { name: "Insert Button" }).dblClick();
    await expect.poll(() => opened).toEqual([["component.editor", { componentId: BUTTON }]]);
    await new Promise((resolve) => setTimeout(resolve, DOUBLE_CLICK_MS + 200));
    expect(html()).toBe(HTML);
  });

  it("inserts nothing for a viewer or while someone else holds the page lock", async () => {
    const viewer = await setup({ role: "viewer" });
    await viewer.select("pa1b2c3d", "p");
    await viewer.screen.getByRole("button", { name: "Insert Button" }).click();
    await expect
      .element(viewer.screen.getByText("You can view this project but not edit it."))
      .toBeVisible();
    expect(viewer.html()).toBe(HTML);
    await viewer.screen.unmount();
    cleanup?.();

    const locked = await setup({ routes: LOCKED_ROUTES });
    await locked.select("pa1b2c3d", "p");
    const card = locked.screen.getByRole("button", { name: "Insert Button" });
    await clickUntil(
      () => card.click(),
      () => document.body.textContent.includes("Maya Lin holds the lock on this page."),
    );
    expect(locked.html()).toBe(HTML);
  });

  it("marks components sharing a tag and does not insert them", async () => {
    const { screen, select, html } = await setup({ conflict: true });
    await expect.element(screen.getByText("Tag conflict").first()).toBeVisible();
    expect(document.querySelectorAll(".cp-comp.is-conflict")).toHaveLength(2);
    await select("pa1b2c3d", "p");
    await expect.poll(() => html()).toBe(HTML);
    const copy = screen.getByRole("button", { name: "Insert Badge copy" });
    await expect.element(copy).toHaveAttribute("aria-disabled", "true");
    // Still clickable (a double-click opens it to rename): the click explains instead.
    await copy.click({ force: true });
    await expect
      .element(screen.getByText(/Another component uses <app-badge>/).first())
      .toBeVisible();
    expect(html()).toBe(HTML);
  });

  it("lists the tags of an ESM import as external: inserted on click, never opened in the editor", async () => {
    const { screen, select, html, opened } = await setup({ external: true });
    const library = screen.getByRole("region", { name: "Kit" });
    await expect.element(library.getByText("External", { exact: true })).toBeVisible();
    // The card names the tag once, with what it is below.
    await expect.element(library.getByText("External element")).toBeVisible();
    expect(library.getByText("ext-badge", { exact: true }).all()).toHaveLength(1);
    const card = library.getByRole("button", { name: "Insert ext-badge" });
    await expect.element(card).toHaveAttribute("draggable", "false");
    expect(library.getByRole("button", { name: "Edit ext-badge" }).query()).toBeNull();
    await select("pa1b2c3d", "p");
    await expect.poll(() => html()).toBe(HTML);
    await card.dblClick();
    await expect
      .poll(() => html(), { timeout: 3000 })
      .toMatch(/<ext-badge data-vid="\w+"><\/ext-badge>/);
    await new Promise((resolve) => setTimeout(resolve, DOUBLE_CLICK_MS + 200));
    expect(opened).toEqual([]);
    expect((html().match(/<ext-badge /g) ?? []).length).toBe(1);
    await library.getByRole("button", { name: "Kit" }).click();
    expect(opened).toEqual([["imports.manage", { tab: "esm" }]]);
  });

  it("keeps at most a few live thumbnails, with placeholders for the rest", async () => {
    const { cards } = await setup({ extra: 12 });
    await expect.poll(() => cards().length).toBe(15);
    await expect
      .poll(() => document.querySelectorAll(".cp-comp__frame").length)
      .toBe(MAX_LIVE_FRAMES);
    expect(document.querySelectorAll("[data-testid=thumbnail-placeholder]")).toHaveLength(
      15 - MAX_LIVE_FRAMES,
    );
  });

  it("creates a component in the project library and opens its editor", async () => {
    const { screen, project, opened, calls } = await setup();
    await screen.getByRole("button", { name: "New component" }).click();
    await expect.poll(() => opened.length).toBe(1);
    const created = readComponents(project).find((component) => component.tag === "app-component");
    expect(created?.name).toBe("Component 4");
    expect(opened[0]).toEqual(["component.editor", { componentId: created?.id }]);
    expect(
      calls.some(
        (call) => call.method === "POST" && call.url.endsWith(`/projects/${PROJECT}/components`),
      ),
    ).toBe(true);
  });
});
