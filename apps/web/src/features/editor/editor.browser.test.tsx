import { addPage, CURRENT_SCHEMA_VERSION, DocId, newId, PageId, projectDoc } from "@virta/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { CollabContext } from "../../collab/useProjectDoc";
import { UiPrefsProvider } from "../../shell/UiPrefsProvider";
import {
  fakeCollab,
  FIRST_BOARD_NAME,
  projectFixture,
  type FakeCollab,
} from "../../test/fake-collab";
import { ThemeProvider, ToastProvider } from "../../ui";
import { EditorRoute } from "./EditorRoute";
import type { Project } from "../projects/project-schemas";
import type * as Y from "yjs";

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

async function open(
  collab: FakeCollab,
  onLeave: () => void = () => undefined,
  connectTimeoutMs?: number,
) {
  const screen = await render(
    <ThemeProvider>
      <ToastProvider>
        <UiPrefsProvider saved={null}>
          <CollabContext value={{ connect: collab.connect }}>
            <EditorRoute project={PROJECT} onLeave={onLeave} connectTimeoutMs={connectTimeoutMs} />
          </CollabContext>
        </UiPrefsProvider>
      </ToastProvider>
    </ThemeProvider>,
  );
  return screen;
}

beforeEach(async () => {
  // The editor shell is a desktop layout (16 · panels work from 1280 to 1920 px wide).
  await page.viewport(1440, 900);
});

afterEach(() => {
  document.documentElement.removeAttribute("data-theme");
});

describe("editor route", () => {
  it("shows the connecting state until the first sync, then the boards", async () => {
    const collab = fakeCollab(projectFixture(), { status: "connecting" });
    await open(collab);
    await expect.element(page.getByRole("status").first()).toHaveTextContent("Connecting…");
    expect(page.getByText(FIRST_BOARD_NAME).query()).toBeNull();

    collab.set({ status: "synced" });
    await expect.element(page.getByText("Saved")).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Name of the first board" }))
      .toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Name of the first board" }))
      .toHaveValue(FIRST_BOARD_NAME);
  });

  it("renames the first board in the document and shows the new name", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    await open(collab);
    const input = page.getByRole("textbox", { name: "Name of the first board" });
    await input.fill("Home");
    await page.getByRole("button", { name: "Save board name" }).click();
    expect(collab.doc.getMap("boards").toJSON()).toMatchObject({
      [Object.keys(collab.doc.getMap("boards").toJSON())[0] ?? ""]: { name: "Home" },
    });
    await expect
      .element(page.getByRole("textbox", { name: "Name of the first board" }))
      .toHaveValue("Home");
  });

  it("shows the live name when a peer renames the board", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    await open(collab);
    const boards = collab.doc.getMap("boards");
    const id = [...boards.keys()][0] ?? "";
    (boards.get(id) as Y.Map<unknown>).set("name", "From a peer");
    await expect.element(page.getByText("From a peer").first()).toBeVisible();
  });

  it("reflects the offline and syncing states", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced" });
    await open(collab);
    collab.set({ status: "syncing" });
    await expect.element(page.getByRole("status").first()).toHaveTextContent("Saving…");
    collab.set({ status: "offline" });
    await expect.element(page.getByRole("status").first()).toHaveTextContent("Offline");
  });

  it("disables the rename and shows a badge for read-only connections", async () => {
    const collab = fakeCollab(projectFixture(), { status: "synced", readOnly: true });
    await open(collab);
    await expect.element(page.getByText("Read only")).toBeVisible();
    await expect
      .element(page.getByRole("textbox", { name: "Name of the first board" }))
      .toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Save board name" })).toBeDisabled();
  });

  it("blocks a document with a newer schema version behind the reload screen", async () => {
    const collab = fakeCollab(projectFixture(CURRENT_SCHEMA_VERSION + 1), { status: "synced" });
    const onLeave = vi.fn();
    await open(collab, onLeave);
    await expect
      .element(page.getByRole("heading", { name: "Reload to keep working" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Reload" })).toBeVisible();
    expect(page.getByRole("textbox", { name: "Name of the first board" }).query()).toBeNull();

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
    await open(collab, undefined, 50);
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
    await expect
      .element(page.getByRole("textbox", { name: "Name of the first board" }))
      .toBeVisible();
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
});
