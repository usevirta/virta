import {
  addPage,
  createPageSourceDoc,
  CURRENT_SCHEMA_VERSION,
  DocId,
  newId,
  NodeId,
  PageId,
  pageSourceDoc,
  PRESENCE_FIELD,
  projectDoc,
} from "@virta/schema";
import { createBoard, createNode, readBoards } from "@virta/schema/ops";
import { frame as makeFrame } from "@virta/schema/ops/test-utils";
import { readUiPrefs } from "@virta/schema/ui-prefs";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { draftStore } from "../../collab/offline";
import { CollabContext } from "../../collab/useProjectDoc";
import { openPanel } from "../../shell/panels/registry";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import {
  fakeCollab,
  FIRST_BOARD_NAME,
  projectFixture,
  type FakeCollab,
} from "../../test/fake-collab";
import { actor, playPeer, presenceOn } from "../../test/fake-presence";
import { ThemeProvider, ToastProvider } from "../../ui";
import { AuthContext } from "../auth/auth-context";
import { ShareNavigation } from "../share/share-navigation";
import { EditorRoute } from "./EditorRoute";
import type { FrameEnv } from "../../canvas/frame/frame-env";
import type { Project } from "../projects/project-schemas";
import type * as Y from "yjs";

vi.mock("../../canvas/frame/frame-env", async () => {
  const { composeFrameDocument } = await import("@virta/render");
  const env: FrameEnv = {
    compose: ({ source }) => composeFrameDocument({ mode: "export", source }),
  };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

const PROJECT: Project = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  workspaceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Checkout",
  slug: "checkout",
  rootDocId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  role: "editor",
  createdAt: "2026-10-02T10:00:00.000Z",
  archivedAt: null,
};
const VIEW_KEY = `virta.view.${PROJECT.id}`;

function LocationProbe() {
  const { pathname, search } = useLocation();
  return (
    <span hidden data-testid="location">
      {pathname + search}
    </span>
  );
}

// Browser test files share one origin (and its localStorage) while they run in parallel, so the
// mode is saved here instead of read from the cache another file may have set to Focus.
async function open(
  collab: FakeCollab,
  onLeave: () => void = () => undefined,
  connectTimeoutMs?: number,
  options: { archive?: () => void; share?: (path: string) => void; url?: string } = {},
) {
  const screen = await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={{ mode: "classic", theme: "system" }}>
          <CollabContext value={{ connect: collab.connect }}>
            <MemoryRouter initialEntries={[options.url ?? "/"]}>
              <LocationProbe />
              <ShareNavigation value={options.share ?? null}>
                <EditorRoute
                  project={PROJECT}
                  chrome={
                    options.archive ? { archive: options.archive, workspace: null } : undefined
                  }
                  onLeave={onLeave}
                  connectTimeoutMs={connectTimeoutMs}
                />
              </ShareNavigation>
            </MemoryRouter>
          </CollabContext>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return screen;
}

/** The row button of a board in the boards list (the breadcrumb shows the name too). */
function boardButton(name: string) {
  return page.getByRole("group", { name: "Boards" }).getByRole("button", { name, exact: true });
}

beforeEach(async () => {
  localStorage.removeItem(VIEW_KEY);
  // The editor shell is a desktop layout (16 · panels work from 1280 to 1920 px wide).
  await page.viewport(1440, 900);
});

afterEach(() => {
  localStorage.removeItem(VIEW_KEY);
  document.documentElement.removeAttribute("data-theme");
});

describe("editor route", () => {
  function boardWithPage() {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    const project = projectDoc(collab.doc);
    const board = readBoards(project)[0];
    if (!board) throw new Error("Missing board");
    const pageId = PageId.parse(newId());
    addPage(
      project,
      {
        id: pageId,
        name: "Home",
        sourceDocId: DocId.parse(crypto.randomUUID()),
        kind: "screen",
        deterministic: false,
        meta: { tags: [] },
        attachments: [],
        datasets: {},
      },
      "system",
    );
    return { collab, project, board, pageId };
  }

  it("limits the same five visible frames to four live pages on a phone", async () => {
    const { collab, project, board, pageId } = boardWithPage();
    for (let i = 0; i < 5; i++) {
      createNode(project, board.id, makeFrame(newId(), { pageId, y: i * 60 }));
    }
    await open(collab);
    const live = () => document.querySelectorAll(".nd-frame iframe").length;
    await expect.poll(live).toBe(5);
    await page.viewport(390, 844);
    await expect.poll(live).toBe(4);
    expect(document.querySelectorAll(".nd-frame")).toHaveLength(5);
  });

  it("fits the board and opens the topmost tapped frame in the same tab on a phone", async () => {
    await page.viewport(390, 844);
    const { collab, project, board, pageId } = boardWithPage();
    const top = NodeId.parse(newId());
    for (const id of [NodeId.parse(newId()), top]) {
      createNode(project, board.id, {
        id,
        type: "frame",
        name: "Home",
        x: 2000,
        y: -900,
        w: 1200,
        h: 800,
        rotation: 0,
        locked: false,
        pageId,
        snapshotId: null,
        viewport: { width: 1200, height: 800 },
        clip: true,
      });
    }
    await open(collab);
    const frame = () => document.querySelector(`[data-node-id="${top}"]`)?.getBoundingClientRect();
    await expect.poll(() => frame()?.left).toBeCloseTo(48, 1);
    const rect = frame();
    const canvas = document.querySelector(".cv");
    if (!rect || !canvas) throw new Error("Missing canvas or frame");
    expect(rect.width).toBeCloseTo(390 - 2 * 48, 1);
    expect(document.querySelector(".sel, .sel-box, .bd-zoom, .bd-hint")).toBeNull();
    const tap = (clientX: number, clientY: number) => {
      for (const type of ["pointerdown", "pointerup"]) {
        canvas.dispatchEvent(
          new PointerEvent(type, {
            pointerType: "touch",
            pointerId: 1,
            bubbles: true,
            cancelable: true,
            clientX,
            clientY,
          }),
        );
      }
    };
    tap(10, rect.top);
    const location = page.getByTestId("location");
    expect(location.element().textContent).toBe(`/?board=${board.id}`);
    tap(rect.left + rect.width / 2, rect.top + rect.height / 2);
    await expect
      .element(location)
      .toHaveTextContent(`/p/${PROJECT.id}/proto/${board.id}?frame=${top}`);
    expect(document.querySelector(".sel-box")).toBeNull();
  });

  it("keeps phone playback inside the shared session", async () => {
    await page.viewport(390, 844);
    const collab = fakeCollab(projectFixture(), { status: "synced", readOnly: true });
    const board = readBoards(projectDoc(collab.doc))[0];
    const share = vi.fn();
    await open(collab, undefined, undefined, { share });
    await page.getByRole("button", { name: "Present" }).click();
    expect(share).toHaveBeenCalledExactlyOnceWith(`/p/${PROJECT.id}/proto/${board?.id}?frame=`);
    expect(page.getByTestId("location").element().textContent).toBe("/");
  });

  it("leaves an empty project untouched on a phone even for an editor", async () => {
    await page.viewport(390, 844);
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    const boards = collab.doc.getMap("boards");
    boards.clear();
    await open(collab);
    await expect.element(page.getByText("No boards yet")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Present" })).toBeDisabled();
    expect(boards.size).toBe(0);
  });

  it.each([true, false])(
    "uses the project archive action only when available (%s)",
    async (allowed) => {
      const archive = vi.fn();
      await open(fakeCollab(projectFixture(), { status: "synced" }), undefined, undefined, {
        archive: allowed ? archive : undefined,
      });
      await expect.element(boardButton(FIRST_BOARD_NAME)).toBeVisible();
      openPanel("project.settings");
      await page.getByRole("button", { name: "Danger zone" }).click();
      const button = page.getByRole("button", { name: "Archive project" });
      if (allowed) {
        await button.click();
        expect(archive).toHaveBeenCalledOnce();
      } else await expect.element(button).toBeDisabled();
    },
  );

  it("shows the connecting state until the first sync, then the boards", async () => {
    const collab = fakeCollab(projectFixture(), { status: "connecting" });
    await open(collab);
    await expect.element(page.getByRole("status").first()).toHaveTextContent("Connecting…");
    expect(page.getByText(FIRST_BOARD_NAME).query()).toBeNull();

    collab.set({ status: "synced" });
    await expect.element(page.getByText("Saved")).toBeVisible();
    await expect.element(boardButton(FIRST_BOARD_NAME)).toBeVisible();
  });

  it("renames a board from the boards list and shows the new name", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    await open(collab);
    await boardButton(FIRST_BOARD_NAME).dblClick();
    await page.getByRole("textbox", { name: "Board name" }).fill("Home");
    await userEvent.keyboard("{Enter}");
    expect(Object.values(collab.doc.getMap("boards").toJSON())).toMatchObject([{ name: "Home" }]);
    await expect.element(boardButton("Home")).toBeVisible();
  });

  it("remembers a board and its camera across switches and a fresh visit without a query", async () => {
    const { collab, project, board } = boardWithPage();
    const second = createBoard(project);
    const update = vi.fn();
    collab.doc.on("update", update);
    const screen = await open(collab, undefined, undefined, { url: "/?keep=yes" });
    await boardButton("Board 2").click();
    await expect
      .element(page.getByTestId("location"))
      .toHaveTextContent(`/?keep=yes&board=${second}`);
    const stored = (): unknown => JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null");
    expect(stored()).toMatchObject({ boardId: second });

    const canvas = document.querySelector(".cv");
    if (!canvas) throw new Error("Missing canvas");
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaX: 25, deltaY: -10 }));
    await page.getByRole("button", { name: "Zoom in" }).click();
    const transform = () => document.querySelector<HTMLElement>(".cv__layer")?.style.transform;
    await expect.poll(stored).toMatchObject({ cameras: { [second]: { zoom: 1.25 } } });
    await expect.poll(transform).toContain("scale(1.25)");
    const saved = transform();

    await boardButton(FIRST_BOARD_NAME).click();
    await expect.poll(transform).toBe("translate(96px, 96px) scale(1)");
    expect(stored()).toMatchObject({ boardId: board.id });
    await boardButton("Board 2").click();
    await expect.poll(transform).toBe(saved);
    await screen.unmount();
    await open(collab);
    await expect.element(boardButton("Board 2")).toHaveAttribute("aria-current", "true");
    await expect.poll(transform).toBe(saved);
    expect(update).not.toHaveBeenCalled();
  });

  it("falls back to the first board when the remembered board is gone", async () => {
    const { collab, project, board } = boardWithPage();
    createBoard(project);
    localStorage.setItem(VIEW_KEY, JSON.stringify({ boardId: newId(), cameras: {} }));
    await open(collab);
    await expect.element(boardButton(FIRST_BOARD_NAME)).toHaveAttribute("aria-current", "true");
    await expect.element(page.getByTestId("location")).toHaveTextContent(`/?board=${board.id}`);
  });

  it("opens the linked board ahead of the remembered board after sync", async () => {
    const { collab, project, board } = boardWithPage();
    const second = createBoard(project);
    collab.set({ status: "connecting" });
    localStorage.setItem(VIEW_KEY, JSON.stringify({ boardId: board.id, cameras: {} }));
    await open(collab, undefined, undefined, { url: `/?board=${second}` });
    collab.set({ status: "synced" });
    await expect.element(boardButton("Board 2")).toHaveAttribute("aria-current", "true");
  });

  it("creates and deletes boards, keeping the last one", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    await open(collab);
    await page.getByRole("button", { name: "New board" }).click();
    await expect.element(boardButton("Board 2")).toBeVisible();
    await expect.element(boardButton("Board 2")).toHaveAttribute("aria-current", "true");
    expect(collab.doc.getMap("boards").size).toBe(2);

    await page.getByRole("button", { name: "Board actions: Board 2" }).click();
    await page.getByRole("menuitem", { name: "Delete board" }).click();
    await page.getByRole("button", { name: "Delete board" }).click();
    await expect.poll(() => collab.doc.getMap("boards").size).toBe(1);
    await expect.element(boardButton(FIRST_BOARD_NAME)).toHaveAttribute("aria-current", "true");

    await page.getByRole("button", { name: "Board actions: Board 1" }).click();
    await expect
      .element(page.getByRole("menuitem", { name: "A project needs at least one board." }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("creates a default board when the synced project has none", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    const boards = collab.doc.getMap("boards");
    for (const key of [...boards.keys()]) boards.delete(key);
    await open(collab);
    await expect.element(boardButton("Board 1")).toBeVisible();
    expect(boards.size).toBe(1);
  });

  it("shows an empty state instead of creating a board for read-only users", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced", readOnly: true });
    const boards = collab.doc.getMap("boards");
    for (const key of [...boards.keys()]) boards.delete(key);
    await open(collab);
    await expect.element(page.getByText("No boards yet")).toBeVisible();
    expect(boards.size).toBe(0);
  });

  it("shows the live name when a peer renames the board", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    await open(collab);
    const boards = collab.doc.getMap("boards");
    const id = [...boards.keys()][0] ?? "";
    (boards.get(id) as Y.Map<unknown>).set("name", "From a peer");
    await expect.element(page.getByText("From a peer").first()).toBeVisible();
  });

  it("defers a conflict and reopens the two versions from the sync menu", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    const drafts = draftStore();
    const sourceDocId = DocId.parse(crypto.randomUUID());
    addPage(
      projectDoc(collab.doc),
      {
        id: PageId.parse(newId()),
        sourceDocId,
        name: "Cart",
        kind: "screen",
        deterministic: true,
        meta: { tags: [] },
        attachments: [],
        datasets: {},
      },
      "user",
    );
    const screen = await open({ ...collab, connect: () => ({ ...collab.connect(), drafts }) });
    drafts.keep(
      sourceDocId,
      createPageSourceDoc(
        {
          html: "<p>Local</p>",
          managedCss: "p { color: red; }",
          js: "document.body.dataset.local = 'yes';",
        },
        "user",
      ),
    );
    const dialog = page.getByRole("dialog", { name: "Offline changes" });
    await expect.element(dialog.getByText("Your offline version")).toBeVisible();
    await expect.element(dialog.getByText("Server version")).toBeVisible();
    const preview = (title: string) =>
      dialog.element().querySelector<HTMLIFrameElement>(`iframe[title="${title}"]`)?.srcdoc;
    await expect.poll(() => preview("Your offline version")).toContain("<p>Local</p>");
    expect(preview("Your offline version")).toContain("p { color: red; }");
    expect(preview("Your offline version")).toContain("document.body.dataset.local");
    // The shared source can arrive after both cards have mounted.
    pageSourceDoc(collab.subdoc(sourceDocId)!).replace("html", "<p>Shared</p>", "system");
    await expect.poll(() => preview("Server version")).toContain("<p>Shared</p>");
    expect(preview("Your offline version")).toContain("<p>Local</p>");
    await dialog.getByRole("button", { name: "Decide later" }).click();
    await page.getByRole("button", { name: "Alternative version available" }).click();
    await page.getByRole("menuitem", { name: "Resolve offline changes…" }).click();
    await dialog.getByRole("button", { name: /Keep theirs/ }).click();
    await dialog.getByRole("button", { name: "Apply" }).click();
    await expect.element(dialog.getByText("Conflict resolved")).toBeVisible();
    expect(drafts.getSnapshot()).toHaveLength(0);
    await screen.unmount();
  });

  it("reflects the offline and syncing states", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    await open(collab);
    collab.set({ status: "syncing" });
    await expect.element(page.getByRole("status").first()).toHaveTextContent("Saving…");
    collab.set({ status: "offline" });
    const label = page.getByRole("button", { name: "Offline", exact: true }).getByRole("status");
    await expect.element(label).toHaveTextContent("Offline");
    expect(label.element().getBoundingClientRect().width).toBeGreaterThan(1);
  });

  it("disables the rename and shows a badge for read-only connections", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced", readOnly: true });
    await open(collab);
    await expect.element(page.getByText("Read only")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "New board" })).toBeDisabled();
  });

  it("blocks a document with a newer schema version behind the reload screen", async () => {
    const collab = fakeCollab(projectFixture(CURRENT_SCHEMA_VERSION + 1), { status: "synced" });
    const onLeave = vi.fn();
    await open(collab, onLeave);
    await expect
      .element(page.getByRole("heading", { name: "Reload to keep working" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(page.getByRole("group", { name: "Boards" }).query()).toBeNull();

    await userEvent.keyboard("{Escape}");
    expect(onLeave).toHaveBeenCalled();
  });

  it("does not judge the document before the first sync", async () => {
    const collab = fakeCollab(projectFixture(CURRENT_SCHEMA_VERSION + 1), { status: "connecting" });
    await open(collab);
    expect(page.getByRole("heading", { name: "Reload to keep working" }).query()).toBeNull();
    collab.set({ status: "synced" });
    await expect
      .element(page.getByRole("heading", { name: "Reload to keep working" }))
      .toBeVisible();
  });

  it("tells the user when the server refuses the document", async () => {
    const collab = fakeCollab(projectFixture(), { status: "offline", denied: true });
    await open(collab);
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "You can't open this project" }))
      .toBeVisible();
  });

  it("shows the reload screen when the server cannot load a document that is too new", async () => {
    const collab = fakeCollab(projectFixture(), { status: "offline", failure: "unsupported" });
    const onLeave = vi.fn();
    await open(collab, onLeave);
    await expect
      .element(page.getByRole("heading", { name: "Reload to keep working" }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(onLeave).toHaveBeenCalled();
  });

  it("shows a retryable error when the server fails to load the document", async () => {
    const collab = fakeCollab(projectFixture(), { status: "offline", failure: "failed" });
    await open(collab);
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Could not open the project" }))
      .toBeVisible();
    const before = collab.opened();
    await page.getByRole("button", { name: "Try again" }).click();
    expect(collab.opened()).toBeGreaterThan(before);
  });

  it("offers a retry when the first sync takes too long", async () => {
    const collab = fakeCollab(projectFixture(), { status: "connecting" });
    await open(collab, undefined, 1000);
    await expect.element(page.getByText("Opening the project…")).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Still connecting" })).toBeVisible();
    expect(page.getByText("Opening the project…").query()).toBeNull();
    await expect.element(page.getByRole("status").first()).toHaveTextContent("Connecting…");

    const before = collab.opened();
    await page.getByRole("button", { name: "Try again" }).click();
    expect(collab.opened()).toBeGreaterThan(before);
    await expect.element(page.getByText("Opening the project…")).toBeVisible();
  });

  it("does not show the slow state once the project has synced", async () => {
    const collab = fakeCollab(projectFixture(), { status: "connecting" });
    await open(collab, undefined, 200);
    collab.set({ status: "synced" });
    await expect.element(page.getByText("Saved")).toBeVisible();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(page.getByRole("heading", { name: "Still connecting" }).query()).toBeNull();
  });

  it("opens no page source subdocument when the project opens", async () => {
    const doc = projectFixture();
    for (const name of ["Home", "Pricing"]) {
      addPage(
        projectDoc(doc),
        {
          id: PageId.parse(newId()),
          name,
          sourceDocId: DocId.parse(crypto.randomUUID()),
          meta: { tags: [] },
          attachments: [],
          datasets: {},
          kind: "screen",
          deterministic: false,
        },
        "system",
      );
    }
    const collab = fakeCollab(doc, { status: "synced" });
    await open(collab);
    await expect.element(boardButton(FIRST_BOARD_NAME)).toBeVisible();
    expect(collab.opened()).toBe(1);
    expect(collab.subdocsOpened()).toEqual([]);
  });

  it("closes the connection when the route unmounts", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    const screen = await open(collab);
    expect(collab.opened()).toBeGreaterThan(0);
    await screen.unmount();
    expect(collab.destroyed()).toBe(collab.opened());
  });

  it("shows the people in the project and their cursors, and shares this user's presence", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    const user = {
      id: "user-gabry",
      email: "gabry@example.com",
      name: "Gabry Rossi",
      locale: null,
      avatarAssetId: null,
      uiPrefs: readUiPrefs(null),
    };
    await render(
      <ThemeProvider>
        <ToastProvider>
          <UiPrefsProvider saved={null}>
            <AuthContext
              value={{
                state: { status: "authenticated", user },
                reload: () => undefined,
                signOut: () => Promise.resolve(),
              }}
            >
              <CollabContext value={{ connect: collab.connect }}>
                <MemoryRouter>
                  <EditorRoute project={PROJECT} onLeave={() => undefined} />
                </MemoryRouter>
              </CollabContext>
            </AuthContext>
          </UiPrefsProvider>
        </ToastProvider>
      </ThemeProvider>,
    );
    await expect.element(boardButton(FIRST_BOARD_NAME)).toBeVisible();
    const awareness = collab.awareness();
    const boardId = readBoards(projectDoc(collab.doc))[0]?.id;
    if (!awareness || !boardId) throw new Error("No presence or board");

    const maya = playPeer(awareness);
    maya.set(presenceOn(actor("user-maya", "Maya Lin"), boardId, { cursor: { x: 40, y: 40 } }));
    const people = page.getByRole("group", { name: "People in this project" });
    await expect.element(people.getByRole("img", { name: "Maya Lin" })).toBeVisible();
    await expect.element(people.getByRole("img", { name: "Gabry Rossi (you)" })).toBeVisible();
    await expect.element(page.getByTestId("remote-cursor")).toHaveTextContent("Maya");

    await expect
      .poll((): unknown => awareness.getLocalState()?.[PRESENCE_FIELD])
      .toMatchObject({ actor: { id: "user-gabry", name: "Gabry Rossi" }, boardId });

    maya.leave();
    await expect.element(page.getByTestId("remote-cursor")).not.toBeInTheDocument();
  });
});
