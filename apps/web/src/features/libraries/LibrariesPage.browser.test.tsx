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

const VERSIONS = [
  {
    id: "f2222222-2222-4222-8222-222222222222",
    number: 2,
    changelog: "Card gets a compact density.",
    publishedAt: "2026-11-20T10:00:00.000Z",
    publishedBy: { id: ADA.id, name: ADA.name },
  },
  {
    id: "f1111111-1111-4111-8111-111111111111",
    number: 1,
    changelog: "",
    publishedAt: "2026-11-02T10:00:00.000Z",
    publishedBy: { id: "99999999-9999-4999-8999-999999999999", name: "Grace Hopper" },
  },
];

function routes(role: string, extra: Record<string, unknown> = {}) {
  return {
    [`GET /libraries/${LIB}/changes`]: jsonResponse({ base: null, changes: [] }),
    [`GET /libraries/${LIB}/versions`]: jsonResponse([]),
    [`GET /projects/${PID}/libraries`]: jsonResponse([]),
    [`GET /projects/${PID}/libraries/content`]: jsonResponse([]),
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

/** Opens the manager from the project, on `tab` (it starts on the project link). */
async function openLibraries(tab?: string) {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Libraries" }).click();
  const dialog = page.getByRole("dialog", { name: "Libraries" });
  await expect.element(dialog).toBeVisible();
  if (tab) await dialog.getByRole("tab", { name: tab }).click();
  return dialog;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("libraries manager", () => {
  it("opens the selected draft, switches libraries and returns to the manager", async () => {
    await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library()]),
      }),
      fakeCollab(projectFixture(), { status: "synced" }),
    );
    const dialog = await openLibraries();
    await dialog.getByRole("button", { name: "Library page" }).click();
    await expect.element(page.getByText("Global · draft")).toBeVisible();
    await page.getByRole("radio", { name: "Project library" }).click();
    await expect.element(page.getByText("Project · draft")).toBeVisible();
    await page.getByRole("radio", { name: "Acme UI" }).click();
    await page.getByRole("button", { name: "Manage", exact: true }).click();
    await expect.element(dialog.getByRole("heading", { name: "Acme UI" })).toBeVisible();
  });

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
    expect(
      calls.find((call) => call.method === "POST" && !call.url.endsWith("/thumbnails"))?.body,
    ).toEqual({
      name: "Acme UI",
      prefix: "acme",
    });
    await expect.element(dialog.getByRole("heading", { name: "Acme UI" })).toBeVisible();
    await expect.element(dialog.getByText("Global · workspace")).toBeVisible();
    await dialog.getByRole("tab", { name: "Draft & versions" }).click();
    await expect.element(dialog.getByText("Not published yet.")).toBeVisible();
    await dialog.getByRole("tab", { name: "Components" }).click();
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
    const dialog = await openLibraries("Draft & versions");
    await expect.element(dialog.getByText("Not linked · v3")).toBeVisible();
    await expect.element(dialog.getByText("Clean")).toBeVisible();
    expect(dialog.getByRole("button", { name: "Publish…" }).elements()).toHaveLength(0);
    await dialog.getByRole("tab", { name: "Components" }).click();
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
    await dialog.getByRole("tab", { name: "Components" }).click();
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

  it("publishes the draft as the next version with a changelog of its changes", async () => {
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library({ latestVersion: 2 })]),
        [`GET /libraries/${LIB}/versions`]: jsonResponse(VERSIONS),
        [`GET /libraries/${LIB}/changes`]: jsonResponse({
          base: 2,
          changes: [
            { kind: "component", change: "added", id: "c1", name: "Badge", tag: "acme-badge" },
            { kind: "component", change: "changed", id: "c2", name: "Card", tag: "acme-card" },
            { kind: "token", change: "removed", type: "variable", id: "v1", name: "color/old" },
          ],
        }),
        [`POST /libraries/${LIB}/versions`]: (call: FakeCall) =>
          jsonResponse(
            {
              id: "f3333333-3333-4333-8333-333333333333",
              number: 3,
              changelog: (call.body as { changelog: string }).changelog,
              publishedAt: "2026-12-12T10:00:00.000Z",
              publishedBy: { id: ADA.id, name: ADA.name },
              changes: [],
            },
            { status: 201 },
          ),
      }),
    );
    const dialog = await openLibraries("Draft & versions");
    await expect.element(dialog.getByText("Unpublished")).toBeVisible();
    await expect.element(dialog.getByText("<acme-badge>")).toBeVisible();
    await expect.element(dialog.getByText("Card gets a compact density.")).toBeVisible();
    await expect.element(dialog.getByText("Grace Hopper")).toBeVisible();

    await dialog.getByRole("button", { name: "Publish…" }).click();
    const publish = page.getByRole("dialog", { name: "Publish Acme UI" });
    await expect.element(publish.getByText("v3")).toBeVisible();
    const changelog = publish.getByLabelText("Changelog");
    await expect
      .element(changelog)
      .toHaveValue("acme-badge: added\nacme-card: changed\ncolor/old: removed");
    await changelog.fill("Badge, and a denser card.");
    await publish.getByRole("button", { name: "Publish", exact: true }).click();
    await expect.element(publish).not.toBeInTheDocument();
    expect(
      calls.find((call) => call.method === "POST" && !call.url.endsWith("/thumbnails"))?.body,
    ).toEqual({
      changelog: "Badge, and a denser card.",
    });
    await expect.element(page.getByText("Acme UI v3 published")).toBeVisible();
    await expect.element(dialog.getByText("Badge, and a denser card.")).toBeVisible();
    await expect.element(dialog.getByText("Clean")).toBeVisible();
    await expect.element(dialog.getByText("Not linked · v3")).toBeVisible();
  });

  const [V2, V1] = VERSIONS as [(typeof VERSIONS)[number], (typeof VERSIONS)[number]];
  const link = (overrides: Record<string, unknown> = {}) => ({
    libraryId: LIB,
    name: "Acme UI",
    prefix: "acme",
    pinned: { id: V1.id, number: 1 },
    latest: { id: V2.id, number: 2, changelog: V2.changelog, publishedAt: V2.publishedAt },
    componentPins: [],
    updates: 0,
    ...overrides,
  });
  it.each([
    ["classic", "light"],
    ["classic", "dark"],
    ["focus", "light"],
    ["focus", "dark"],
  ])("copies the selected publication in %s mode with the %s theme", async (mode, theme) => {
    const floating = theme === "dark";
    const initial = floating ? V2 : V1;
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        "GET /auth/me": jsonResponse({ ...ADA, uiPrefs: { mode, theme } }),
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library({ latestVersion: 2 })]),
        [`GET /libraries/${LIB}/versions`]: jsonResponse(VERSIONS),
        [`GET /projects/${PID}/libraries`]: jsonResponse([
          floating ? link({ pinned: null }) : link(),
        ]),
        [`GET /projects/${PID}/libraries/${LIB}/versions/${V1.id}/copy-preview`]: jsonResponse({
          components: 2,
          tokens: 4,
          assets: 1,
          instances: 3,
        }),
        [`GET /projects/${PID}/libraries/${LIB}/versions/${V2.id}/copy-preview`]: jsonResponse({
          components: 5,
          tokens: 8,
          assets: 2,
          instances: 3,
        }),
        [`POST /projects/${PID}/libraries/${LIB}/copy`]: jsonResponse({ id: PID }, { status: 201 }),
      }),
      fakeCollab(projectFixture(), { status: "synced" }),
    );
    const manager = await openLibraries();
    await manager.getByRole("button", { name: "Copy into project…" }).click();
    const dialog = page.getByRole("dialog", { name: "Copy into project library" });
    const prefix = dialog.getByLabelText("Tag prefix");
    await expect.element(prefix).toHaveValue("acme-copy");
    expect(document.documentElement.dataset["mode"]).toBe(mode);
    expect(document.documentElement.dataset["theme"]).toBe(theme);
    const version = dialog.getByLabelText("From version");
    await expect.element(version).toHaveValue(initial.id);
    await expect
      .element(dialog.getByText("Remap 3 instances to the copied components and unlink Acme UI."))
      .toBeVisible();
    await expect
      .element(dialog.getByText(`copied_from: ${LIB}@v${initial.number} (informational)`))
      .toBeVisible();
    const modal = dialog.element();
    const animations = [...modal.getAnimations(), ...(modal.parentElement?.getAnimations() ?? [])];
    await Promise.all(animations.map((animation) => animation.finished));
    await dialog.screenshot({ save: false });
    await version.selectOptions(V2.id);
    await expect.element(dialog.getByLabelText("5 components (deep copy)")).toBeChecked();
    await expect.element(dialog.getByLabelText("8 tokens")).toBeChecked();
    await expect.element(dialog.getByLabelText("2 assets (referenced)")).toBeDisabled();
    await prefix.fill("acme");
    await expect.element(dialog.getByRole("button", { name: "Create copy" })).toBeDisabled();
    await prefix.fill("checkout-copy");
    await dialog.getByLabelText("Replace global with copy").click();
    await dialog.getByRole("button", { name: "Create copy" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(calls.find((call) => call.url.endsWith("/copy"))?.body).toEqual({
      versionId: V2.id,
      name: "Acme UI (copy)",
      prefix: "checkout-copy",
      replace: true,
    });
  });
  const CARD = "cardcardcard";
  const card = (template: string) => ({
    id: CARD,
    name: "Card",
    tag: "acme-card",
    props: [],
    slots: [{ name: "" }],
    encapsulation: "light",
    template,
    css: "",
    js: "",
  });

  it("links the library to the project at its latest version", async () => {
    let links: unknown[] = [];
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library({ latestVersion: 2 })]),
        [`GET /libraries/${LIB}/versions`]: jsonResponse(VERSIONS),
        [`GET /projects/${PID}/libraries`]: () => jsonResponse(links),
        [`POST /projects/${PID}/libraries`]: () => {
          links = [link({ pinned: { id: V2.id, number: 2 } })];
          return jsonResponse(links[0], { status: 201 });
        },
      }),
      fakeCollab(projectFixture(), { status: "synced" }),
    );
    const dialog = await openLibraries();
    await expect.element(dialog.getByText("Not linked to Checkout")).toBeVisible();
    await dialog.getByRole("button", { name: "Link at v2" }).click();
    expect(
      calls.find((call) => call.method === "POST" && !call.url.endsWith("/thumbnails"))?.body,
    ).toEqual({ libraryId: LIB });
    await expect.element(dialog.getByText("Linked to Checkout")).toBeVisible();
    await expect
      .element(dialog.getByText("Up to date on v2. No newer version has been published."))
      .toBeVisible();
    await expect.element(dialog.getByLabelText("Pinned")).toHaveValue(V2.id);
    await expect.element(dialog.getByText("Linked · pinned v2")).toBeVisible();
    // The editor reloads what frames render from the linked libraries.
    await expect
      .poll(() => calls.filter((call) => call.url === `/projects/${PID}/libraries/content`).length)
      .toBe(2);
  });

  it("previews and accepts updates per component, then all of them", async () => {
    let current = link({ updates: 2 });
    let accepted = false;
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library({ latestVersion: 2 })]),
        [`GET /libraries/${LIB}/versions`]: jsonResponse(VERSIONS),
        [`GET /projects/${PID}/libraries`]: () => jsonResponse([current]),
        [`GET /projects/${PID}/libraries/${LIB}/updates`]: () =>
          jsonResponse({
            pinned: { id: V1.id, number: 1 },
            latest: current.latest,
            versions: [current.latest],
            changes: [
              ...(accepted
                ? []
                : [
                    {
                      kind: "component",
                      change: "changed",
                      id: CARD,
                      name: "Card",
                      tag: "acme-card",
                      before: card("<div>Old</div>"),
                      after: card("<div>New</div>"),
                    },
                  ]),
              { kind: "token", change: "added", type: "variable", id: "v1", name: "color/brand" },
            ],
          }),
        [`POST /projects/${PID}/libraries/${LIB}/components/${CARD}/accept`]: () => {
          accepted = true;
          current = link({ updates: 1, componentPins: [{ componentId: CARD, number: 2 }] });
          return jsonResponse(current);
        },
        [`PUT /projects/${PID}/libraries/${LIB}/pin`]: () => {
          current = link({ pinned: { id: V2.id, number: 2 } });
          return jsonResponse(current);
        },
      }),
      fakeCollab(projectFixture(), { status: "synced" }),
    );
    const dialog = await openLibraries();
    await expect.element(dialog.getByRole("tab", { name: "Project link 2" })).toBeVisible();
    await expect.element(dialog.getByText("Updates available")).toBeVisible();
    await expect.element(dialog.getByText("Card gets a compact density.")).toBeVisible();
    await expect.element(dialog.getByText("color/brand")).toBeVisible();

    await dialog.getByRole("button", { name: "Preview" }).click();
    await expect.element(dialog.getByText("Pinned v1", { exact: true })).toBeVisible();
    await expect.element(dialog.getByTitle("Preview of <acme-card>").first()).toBeVisible();
    await dialog.getByRole("button", { name: "Accept", exact: true }).click();
    await expect.element(page.getByText("Accepted <acme-card> from v2")).toBeVisible();
    await expect.element(dialog.getByText("Accepted", { exact: true })).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Accept all (1)" })).toBeVisible();

    await expect
      .element(
        dialog.getByText(
          "Choosing a pinned version or selecting “Accept all” clears all per-component pins.",
        ),
      )
      .toBeVisible();
    await dialog.getByRole("button", { name: "Accept all (1)" }).click();
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({ versionId: V2.id });
    await expect
      .element(dialog.getByText("Up to date on v2. No newer version has been published."))
      .toBeVisible();
    await expect.element(page.getByText("Accepted all updates. Pinned to v2")).toBeVisible();
  });

  it("asks before unlinking a library whose components are in use", async () => {
    let links = [link({ pinned: { id: V2.id, number: 2 } })];
    await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/libraries`]: jsonResponse([library({ latestVersion: 2 })]),
        [`GET /libraries/${LIB}/versions`]: jsonResponse(VERSIONS),
        [`GET /projects/${PID}/libraries`]: () => jsonResponse(links),
        [`GET /projects/${PID}/libraries/${LIB}/usage`]: jsonResponse({ instances: 3 }),
        [`DELETE /projects/${PID}/libraries/${LIB}`]: () => {
          links = [];
          return new Response(null, { status: 204 });
        },
      }),
      fakeCollab(projectFixture(), { status: "synced" }),
    );
    const dialog = await openLibraries();
    await dialog.getByRole("button", { name: "Unlink" }).click();
    const confirm = page.getByRole("dialog", { name: "Unlink Acme UI?" });
    await expect
      .element(
        confirm.getByText(
          "3 instances of its components in this project stop rendering until you link the library again.",
        ),
      )
      .toBeVisible();
    await confirm.getByRole("button", { name: "Unlink" }).click();
    await expect.element(confirm).not.toBeInTheDocument();
    await expect.element(dialog.getByText("Not linked to Checkout")).toBeVisible();
    await expect.element(page.getByText("Unlinked Acme UI")).toBeVisible();
  });
});
