import { createComponent, newId, projectDoc } from "@virta/schema";
import { beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { fakeCollab, projectFixture } from "../../test/fake-collab";
import { errorResponse, jsonResponse, type FakeCall } from "../../test/fake-fetch";
import { renderApp } from "../../test/render-app";

const ADA = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  name: "Ada Lovelace",
  locale: null,
  avatarAssetId: null,
};
const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const LIB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

const library = (overrides: Record<string, unknown> = {}) => ({
  id: LIB,
  workspaceId: WS,
  name: "Acme UI",
  prefix: "acme",
  docId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  role: "editor",
  createdAt: "2026-12-01T10:00:00.000Z",
  latestVersion: null,
  linkedProjects: 0,
  ...overrides,
});

function routes(role: string, extra: Record<string, unknown> = {}) {
  return {
    "GET /auth/me": jsonResponse(ADA),
    "GET /workspaces": jsonResponse([
      { id: WS, name: "Acme", slug: "acme", role, createdAt: "2026-10-01T10:00:00.000Z" },
    ]),
    [`GET /projects/${PID}`]: jsonResponse({
      id: PID,
      workspaceId: WS,
      name: "Checkout",
      slug: "checkout",
      rootDocId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      role,
      createdAt: "2026-10-02T10:00:00.000Z",
      archivedAt: null,
    }),
    ...extra,
  } as Parameters<typeof renderApp>[1];
}

async function openLibraries() {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Libraries" }).click();
  const dialog = page.getByRole("dialog", { name: "Libraries" });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("libraries manager", () => {
  it("creates a library and explains a prefix already in use", async () => {
    let posts = 0;
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([]),
        [`POST /workspaces/${WS}/libraries`]: (call: FakeCall) => {
          posts += 1;
          if (posts > 1) return errorResponse(409, "conflict");
          const body = call.body as { name: string; prefix: string };
          return jsonResponse(library(body), { status: 201 });
        },
      }),
      fakeCollab(projectFixture(), { status: "synced" }),
    );
    const dialog = await openLibraries();
    await expect.element(dialog.getByText("No workspace libraries yet")).toBeVisible();

    await dialog.getByRole("button", { name: "New library" }).click();
    const create = page.getByRole("dialog", { name: "New workspace library" });
    await create.getByLabelText("Name").fill("Acme UI");
    await create.getByLabelText("Tag prefix").fill("Acme");
    await expect.element(create.getByText("Tags look like acme-button.")).toBeVisible();
    await create.getByRole("button", { name: "Create library" }).click();
    await expect.element(create).not.toBeInTheDocument();
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({
      name: "Acme UI",
      prefix: "acme",
    });
    await expect.element(dialog.getByRole("heading", { name: "Acme UI" })).toBeVisible();
    await expect.element(dialog.getByText("Global · workspace")).toBeVisible();
    await expect.element(dialog.getByText("No components in this library yet")).toBeVisible();

    await dialog.getByRole("button", { name: "New library" }).click();
    const again = page.getByRole("dialog", { name: "New workspace library" });
    await again.getByLabelText("Name").fill("Acme again");
    await again.getByLabelText("Tag prefix").fill("acme");
    await again.getByRole("button", { name: "Create library" }).click();
    await expect
      .element(again.getByText("Another library of this workspace already uses this prefix."))
      .toBeVisible();
  });

  it("lets viewers browse the components of a library but not edit it", async () => {
    const doc = projectFixture();
    createComponent(
      projectDoc(doc),
      { id: newId<"ComponentId">(), tag: "app-button", name: "Button", slots: [{ name: "" }] },
      {},
      "system",
    );
    await renderApp(
      `/p/${PID}`,
      routes("viewer", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([
          library({ role: "viewer", latestVersion: 3 }),
        ]),
      }),
      fakeCollab(doc, { status: "synced" }),
    );
    const dialog = await openLibraries();
    await expect.element(dialog.getByText("Latest v3")).toBeVisible();
    await expect.element(dialog.getByRole("cell", { name: "app-button" })).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Open" })).toBeVisible();
    expect(dialog.getByRole("button", { name: "New library" }).elements()).toHaveLength(0);
    expect(dialog.getByRole("button", { name: "Rename" }).elements()).toHaveLength(0);
    expect(dialog.getByRole("button", { name: "New component" }).elements()).toHaveLength(0);
  });

  it("refuses to delete a library that projects still link", async () => {
    await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library({ linkedProjects: 2 })]),
      }),
    );
    const dialog = await openLibraries();
    await dialog.getByRole("button", { name: "Delete" }).click();
    const confirm = page.getByRole("dialog", { name: "Delete Acme UI?" });
    await expect
      .element(confirm.getByText("2 projects link this library. Unlink them first."))
      .toBeVisible();
    await expect.element(confirm.getByRole("button", { name: "Delete library" })).toBeDisabled();
  });

  it("edits a component of the draft in the component editor, locked per library", async () => {
    const doc = projectFixture();
    createComponent(
      projectDoc(doc),
      { id: newId<"ComponentId">(), tag: "app-button", name: "Button", slots: [{ name: "" }] },
      {},
      "system",
    );
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library()]),
        [`GET /libraries/${LIB}`]: jsonResponse(library()),
        [`GET /libraries/${LIB}/locks`]: jsonResponse({ locks: [] }),
      }),
      fakeCollab(doc, { status: "synced" }),
    );
    const dialog = await openLibraries();
    await dialog.getByRole("button", { name: "Edit" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(page.getByText("<app-button>")).toBeVisible();
    await expect.element(page.getByText("Acme UI")).toBeVisible();
    await expect
      .poll(() =>
        calls.some(
          (call) => call.method === "POST" && call.url.startsWith(`/libraries/${LIB}/locks/`),
        ),
      )
      .toBe(true);
  });
});
