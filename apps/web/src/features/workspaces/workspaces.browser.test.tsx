import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { getI18n, LOCALE_STORAGE_KEY, setUserLocalePreference } from "../../i18n";
import { errorResponse, jsonResponse, type FakeCall } from "../../test/fake-fetch";
import { renderApp } from "../../test/render-app";

const ADA = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  name: "Ada Lovelace",
  locale: null,
  avatarAssetId: null,
};
const BOB = {
  userId: "22222222-2222-4222-8222-222222222222",
  email: "bob@example.com",
  name: "Bob Stone",
  avatarAssetId: null,
  role: "editor",
};
const ADA_MEMBER = {
  userId: ADA.id,
  email: ADA.email,
  name: ADA.name,
  avatarAssetId: null,
  role: "admin",
};

function workspace(role: "admin" | "editor" | "viewer") {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    name: "Acme",
    slug: "acme",
    role,
    createdAt: "2026-10-01T10:00:00.000Z",
  };
}

function project(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    workspaceId: workspace("admin").id,
    name: "Checkout",
    slug: "checkout",
    rootDocId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    role: "admin",
    createdAt: "2026-10-02T10:00:00.000Z",
    archivedAt: null,
    ...overrides,
  };
}

const WS = workspace("admin").id;

afterEach(async () => {
  localStorage.clear();
  await setUserLocalePreference(null);
  localStorage.removeItem(LOCALE_STORAGE_KEY);
  await getI18n().changeLanguage("en");
});

describe("workspace home", () => {
  it("opens the first workspace and lists its projects", async () => {
    await renderApp("/", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
      [`GET /workspaces/${WS}/projects`]: jsonResponse([project()]),
    });
    await expect.element(page.getByRole("button", { name: "Switch workspace" })).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Checkout" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "New project" })).toBeVisible();
  });

  it("filters recent projects, stars cards and saves the sort and view", async () => {
    const mine = project({
      mine: true,
      frameCount: 3,
      restricted: true,
      guestCount: 2,
      editors: [{ id: BOB.userId, name: BOB.name }],
      lastOpenedAt: "2026-10-04T10:00:00.000Z",
      coverFrameId: "frame",
    });
    const other = project({ id: "second", name: "Alpha" });
    const { calls } = await renderApp("/w/acme", {
      "GET /auth/me": jsonResponse({ ...ADA, uiPrefs: { mode: "focus", theme: "dark" } }),
      "GET /workspaces": jsonResponse([{ ...workspace("admin"), memberCount: 2 }]),
      [`GET /workspaces/${WS}/projects`]: (call: FakeCall) =>
        jsonResponse(call.search?.includes("archived=true") ? [] : [mine, other]),
      [`GET /projects/${mine.id}/frames/frame/thumbnail`]: jsonResponse({ url: null }),
      [`PATCH /projects/${mine.id}/star`]: jsonResponse({ starred: true }),
      "PATCH /me/preferences": () =>
        jsonResponse({ mode: "focus", theme: "dark", projectView: "list", projectSort: "name" }),
      [`GET /workspaces/${WS}/libraries`]: jsonResponse([]),
    });
    await expect.element(page.getByText("2 members")).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Recent" })).toBeVisible();
    await expect.element(page.getByText(/Edited .* · 3 frames/)).toBeVisible();
    await expect.element(page.getByText("Restricted")).toBeVisible();
    await expect.element(page.getByText("2 guests")).toBeVisible();
    await expect.element(page.getByRole("img", { name: BOB.name })).toBeVisible();
    await page.getByRole("radio", { name: "Mine" }).click();
    await expect.element(page.getByRole("heading", { name: "Recent" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("link", { name: "Alpha" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Star", exact: true }).click();
    await expect
      .element(page.getByRole("button", { name: "Remove from starred" }))
      .toHaveAttribute("aria-pressed", "true");
    await page.getByRole("radio", { name: "Starred" }).click();
    await expect.element(page.getByRole("link", { name: "Checkout" })).toBeVisible();
    await page.getByRole("radio", { name: "All", exact: true }).click();
    await page.getByRole("radio", { name: "List" }).click();
    await page.getByRole("combobox", { name: "Sort projects" }).selectOptions("Name");
    await expect
      .element(page.getByRole("table").getByRole("link").first())
      .toHaveTextContent("Alpha");
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
      { starred: true },
      { projectView: "list" },
      { projectSort: "name" },
    ]);
    await page.getByRole("button", { name: "Libraries" }).click();
    await expect.element(page.getByRole("dialog", { name: "Libraries" })).toBeVisible();
  });

  it("creates a project and shows it in the list", async () => {
    const created = project({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      name: "Landing",
      slug: "landing",
    });
    let projects = [project()];
    const { calls } = await renderApp("/w/acme", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
      [`GET /workspaces/${WS}/projects`]: () => jsonResponse(projects),
      [`POST /workspaces/${WS}/projects`]: () => {
        projects = [created, ...projects];
        return jsonResponse(created, { status: 201 });
      },
    });

    await page.getByRole("button", { name: "New project" }).click();
    const dialog = page.getByRole("dialog", { name: "New project" });
    await expect.element(dialog).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: "Project name" })).toHaveFocus();
    await page.getByRole("textbox", { name: "Project name" }).fill("  Landing ");
    await page.getByRole("button", { name: "Create project" }).click();

    await expect.element(page.getByRole("link", { name: "Landing" })).toBeVisible();
    await expect.element(dialog).not.toBeInTheDocument();
    const post = calls.find((call) => call.method === "POST");
    expect(post?.body).toEqual({ name: "Landing" });
  });

  it("asks for a name before creating a project", async () => {
    const { calls } = await renderApp("/w/acme", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
      [`GET /workspaces/${WS}/projects`]: jsonResponse([project()]),
    });
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByRole("button", { name: "Create project" }).click();
    await expect
      .element(page.getByRole("alert").getByText("Enter a name to continue."))
      .toBeVisible();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("does not offer New project to a viewer", async () => {
    await renderApp("/w/acme", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("viewer")]),
      [`GET /workspaces/${WS}/projects`]: jsonResponse([project({ role: "viewer" })]),
    });
    await expect.element(page.getByRole("link", { name: "Checkout" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "New project" })).not.toBeInTheDocument();
  });

  it("archives a project with an undo and loads the archived list on demand", async () => {
    let archived = false;
    const { calls } = await renderApp("/w/acme", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
      [`GET /workspaces/${WS}/projects`]: (call: FakeCall) => {
        const wantsArchived = call.search?.includes("archived=true") ?? false;
        return jsonResponse(archived === wantsArchived ? [project()] : []);
      },
      [`POST /projects/${project().id}/archive`]: () => {
        archived = true;
        return jsonResponse(project({ archivedAt: "2026-10-03T10:00:00.000Z" }));
      },
      [`POST /projects/${project().id}/unarchive`]: () => {
        archived = false;
        return jsonResponse(project());
      },
    });
    await page.getByRole("button", { name: "Actions for Checkout" }).click();
    await page.getByRole("menuitem", { name: "Archive" }).click();
    await expect.element(page.getByText("Archived “Checkout”")).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Checkout" })).not.toBeInTheDocument();

    await page.getByRole("radio", { name: "Archived" }).click();
    await expect.element(page.getByRole("link", { name: "Checkout" })).toBeVisible();
    expect(calls.some((call) => call.search?.includes("archived=true"))).toBe(true);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect.element(page.getByRole("link", { name: "Checkout" })).not.toBeInTheDocument();
  });

  it("renames a project", async () => {
    let name = "Checkout";
    const { calls } = await renderApp("/w/acme", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
      [`GET /workspaces/${WS}/projects`]: () => jsonResponse([project({ name })]),
      [`PATCH /projects/${project().id}`]: (call: FakeCall) => {
        name = (call.body as { name: string }).name;
        return jsonResponse(project({ name }));
      },
    });
    await page.getByRole("button", { name: "Actions for Checkout" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const field = page.getByRole("textbox", { name: "Project name" });
    await expect.element(field).toHaveValue("Checkout");
    await field.fill("Payments");
    await page.getByRole("button", { name: "Save" }).click();
    await expect.element(page.getByRole("link", { name: "Payments" })).toBeVisible();
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ name: "Payments" });
  });

  it("offers to create a workspace when the user has none", async () => {
    let list: unknown[] = [];
    const created = workspace("admin");
    const { calls } = await renderApp("/", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": () => jsonResponse(list),
      "POST /workspaces": () => {
        list = [created];
        return jsonResponse(created, { status: 201 });
      },
      [`GET /workspaces/${WS}/projects`]: jsonResponse([]),
    });
    await expect
      .element(page.getByRole("heading", { name: "Welcome, Ada Lovelace" }))
      .toBeVisible();
    await page.getByRole("button", { name: "Create workspace" }).click();
    await page.getByRole("textbox", { name: "Workspace name" }).fill("Acme");
    await page.getByRole("button", { name: "Create workspace" }).last().click();
    await expect.element(page.getByText("No projects yet")).toBeVisible();
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ name: "Acme" });
  });

  it("says so when the workspace does not exist for this user", async () => {
    await renderApp("/w/ghost", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
    });
    await expect.element(page.getByRole("heading", { name: "Workspace not found" })).toBeVisible();
  });
});

describe("members", () => {
  function members(role: "admin" | "editor" | "viewer", extra: Record<string, never> = {}) {
    return {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace(role)]),
      [`GET /workspaces/${WS}/projects`]: jsonResponse([]),
      [`GET /workspaces/${WS}/members/directory`]: jsonResponse({
        projects: [],
        activity: [],
        pending: [],
        agents: [],
      }),
      ...extra,
    };
  }
  it("lists project access, agent owners, permissions and pending links", async () => {
    const id = crypto.randomUUID(),
      base = `/workspaces/${WS}/members`,
      now = new Date().toISOString();
    const { calls } = await renderApp("/w/acme/members", {
      ...members("admin"),
      [`GET ${base}`]: jsonResponse([ADA_MEMBER, BOB]),
      [`GET ${base}/directory`]: jsonResponse({
        projects: [{ id: crypto.randomUUID(), name: "Brand book" }],
        activity: [{ userId: ADA.id, lastActiveAt: now }],
        agents: [
          {
            userId: ADA.id,
            name: "Build bot",
            kind: "token",
            scopes: ["read", "write"],
            lastUsedAt: null,
          },
        ],
        pending: [
          {
            id,
            userId: BOB.userId,
            role: "editor",
            email: BOB.email,
            inviter: ADA.name,
            createdAt: now,
          },
        ],
      }),
      [`POST ${base}/${BOB.userId}/invites/${id}/resend`]: new Response(null, { status: 204 }),
    });
    await page.getByText("1 project", { exact: true }).first().click();
    await expect.element(page.getByText("Brand book").first()).toBeVisible();
    await expect.element(page.getByText("Token owned by Ada Lovelace")).toBeVisible();
    await page.getByRole("tab", { name: "Roles & permissions" }).click();
    await expect.element(page.getByText("Manage members", { exact: true })).toBeVisible();
    await page.getByRole("tab", { name: /Pending/ }).click();
    await page.getByRole("button", { name: "Resend" }).click();
    await expect.element(page.getByText("Invitation resent")).toBeVisible();
    expect(calls.some((call) => call.url.endsWith("/resend"))).toBe(true);
  });
  it("changes a member's role through the API and confirms it", async () => {
    let bobRole = "editor";
    const { calls } = await renderApp("/w/acme/members", {
      ...members("admin"),
      [`GET /workspaces/${WS}/members`]: () =>
        jsonResponse([ADA_MEMBER, { ...BOB, role: bobRole }]),
      [`PATCH /workspaces/${WS}/members/${BOB.userId}`]: (call: FakeCall) => {
        bobRole = (call.body as { role: string }).role;
        return jsonResponse({ ...BOB, role: bobRole });
      },
    });
    const select = page.getByRole("combobox", { name: "Role of Bob Stone" });
    await expect.element(select).toHaveValue("editor");
    await select.selectOptions("viewer");
    await expect.element(page.getByText("Bob Stone is now Viewer")).toBeVisible();
    await expect.element(select).toHaveValue("viewer");
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ role: "viewer" });
  });

  it("explains that the last admin cannot be demoted and keeps the role", async () => {
    await renderApp("/w/acme/members", {
      ...members("admin"),
      [`GET /workspaces/${WS}/members`]: jsonResponse([ADA_MEMBER]),
      [`PATCH /workspaces/${WS}/members/${ADA.id}`]: errorResponse(409, "conflict"),
    });
    const select = page.getByRole("combobox", { name: "Role of Ada Lovelace" });
    await select.selectOptions("viewer");
    await expect
      .element(page.getByRole("alert").getByText(/needs at least one admin/))
      .toBeVisible();
    await expect.element(select).toHaveValue("admin");
  });

  it("invites by email and reports validation, duplicates and rate limits", async () => {
    let attempt = 0;
    const { calls } = await renderApp("/w/acme/members", {
      ...members("admin"),
      [`GET /workspaces/${WS}/members`]: jsonResponse([ADA_MEMBER]),
      [`POST /workspaces/${WS}/members`]: () => {
        attempt += 1;
        if (attempt === 1) return errorResponse(409, "conflict");
        if (attempt === 2) return errorResponse(429, "rate_limited", { "retry-after": "120" });
        return jsonResponse(BOB, { status: 201 });
      },
    });
    const email = page.getByRole("textbox", { name: "Email address to invite" });
    const send = page.getByRole("button", { name: "Send invite" });

    await send.click();
    await expect.element(page.getByText("Enter an email address to invite.")).toBeVisible();
    await email.fill("nope");
    await send.click();
    await expect.element(page.getByText("Enter a valid email address.")).toBeVisible();
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    await email.fill("bob@example.com");
    await send.click();
    await expect
      .element(page.getByText("bob@example.com is already a member of this workspace."))
      .toBeVisible();
    await send.click();
    await expect.element(page.getByText(/Too many attempts/)).toBeVisible();
    await send.click();
    await expect
      .element(page.getByText("bob@example.com was added to the workspace"))
      .toBeVisible();
    expect(calls.filter((call) => call.method === "POST").at(-1)?.body).toEqual({
      email: "bob@example.com",
      role: "editor",
    });
  });

  it("hides the management controls from a non-admin", async () => {
    await renderApp("/w/acme/members", {
      ...members("editor"),
      [`GET /workspaces/${WS}/members`]: jsonResponse([ADA_MEMBER, BOB]),
    });
    await expect.element(page.getByRole("table", { name: "Workspace members" })).toBeVisible();
    await expect.element(page.getByText(/Only admins can invite people/)).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Send invite" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("combobox", { name: /Role of/ })).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
  });

  it("removes a member after confirmation", async () => {
    const { calls } = await renderApp("/w/acme/members", {
      ...members("admin"),
      [`GET /workspaces/${WS}/members`]: jsonResponse([ADA_MEMBER, BOB]),
      [`DELETE /workspaces/${WS}/members/${BOB.userId}`]: new Response(null, { status: 204 }),
    });
    await page.getByRole("button", { name: "Remove Bob Stone" }).click();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect.element(page.getByText("Bob Stone was removed")).toBeVisible();
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });
});

describe("workspace settings", () => {
  const AUDIT = `/workspaces/${WS}/audit`;
  const ORIGINS = `/workspaces/${WS}/import-origins`;
  function settings(role: "admin" | "editor" | "viewer") {
    return {
      [`GET ${AUDIT}`]: jsonResponse({ items: [], nextCursor: null }),
      [`GET /workspaces/${WS}/members`]: jsonResponse([ADA_MEMBER, BOB]),
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace(role)]),
      [`GET /workspaces/${WS}/projects`]: jsonResponse([]),
    };
  }

  it("lists activity for admins and appends older entries using the cursor", async () => {
    const entry = {
      id: 2,
      actorId: BOB.userId,
      actorKind: "user",
      action: "project.create",
      createdAt: "2026-10-01T10:00:00.000Z",
    };
    await renderApp("/w/acme/settings", {
      ...settings("admin"),
      [`GET ${ORIGINS}`]: jsonResponse({ origins: [] }),
      [`GET ${AUDIT}`]: ({ search }) =>
        new URLSearchParams(search).get("cursor") === "older"
          ? jsonResponse({
              items: [
                { ...entry, id: 1, actorKind: "agent", actorId: ADA.id, action: "future.event" },
              ],
              nextCursor: null,
            })
          : jsonResponse({ items: [entry], nextCursor: "older" }),
    });
    const activity = page.getByRole("table", { name: "Activity" });
    await expect.element(activity.getByText(BOB.name)).toBeVisible();
    await expect.element(activity.getByText("Created a project")).toBeVisible();
    await expect.element(activity.getByText(/2026/)).toBeVisible();
    const more = page.getByRole("button", { name: "Load more" });
    await more.click();
    await expect.element(activity.getByText("future.event")).toBeVisible();
    await expect.element(activity.getByText("Agent (Ada Lovelace)")).toBeVisible();
    expect(activity.getByText(BOB.name).query()).not.toBeNull();
    expect(more.query()).toBeNull();
  });

  it("renames a workspace from the switcher and updates the header", async () => {
    const { calls } = await renderApp("/w/acme", {
      ...settings("admin"),
      "GET /workspaces": jsonResponse([{ ...workspace("admin"), memberCount: 2 }]),
      [`GET ${ORIGINS}`]: jsonResponse({ origins: [] }),
      [`PATCH /workspaces/${WS}`]: jsonResponse({ ...workspace("admin"), name: "Acme Studio" }),
    });
    const switcher = page.getByRole("button", { name: "Switch workspace" });
    await switcher.click();
    await page.getByRole("menuitem", { name: "Rename workspace" }).click();
    const section = page.getByRole("region", { name: "Name" });
    const input = section.getByRole("textbox", { name: "Name" });
    const save = section.getByRole("button", { name: "Save" });
    await expect.element(input).toHaveValue("Acme");
    await expect.element(save).toBeDisabled();
    await userEvent.fill(input, "   ");
    await expect.element(save).toBeDisabled();
    await userEvent.fill(input, "  Acme Studio  ");
    await expect.element(save).toBeEnabled();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("Workspace renamed")).toBeVisible();
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ name: "Acme Studio" });
    await expect.element(input).toHaveValue("Acme Studio");
    await expect.element(save).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await expect.element(switcher).toMatchTextContent(/Acme Studio/);
    await expect.element(switcher).toMatchTextContent(/2 members/);
  });

  it("lets an admin allow import domains, with requests for some, and saves them", async () => {
    let origins = [{ origin: "https://fonts.example.com", allowConnect: false }];
    const { calls } = await renderApp("/w/acme", {
      ...settings("admin"),
      [`GET ${ORIGINS}`]: () => jsonResponse({ origins }),
      [`PUT ${ORIGINS}`]: (call: FakeCall) => {
        origins = (call.body as { origins: typeof origins }).origins;
        return jsonResponse({ origins });
      },
    });
    await page.getByRole("button", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog", { name: "Workspace settings" });
    await expect.element(dialog.getByText("https://fonts.example.com")).toBeVisible();
    const save = dialog
      .getByRole("region", { name: "Allowed import domains" })
      .getByRole("button", { name: "Save" });
    await expect.element(save).toBeDisabled();

    const input = dialog.getByRole("textbox", { name: "Domain to allow" });
    await userEvent.fill(input, "https://a.com; script-src *");
    await dialog.getByRole("button", { name: "Allow" }).click();
    await expect.element(dialog.getByText(/Use plain https domains/)).toBeVisible();
    await userEvent.fill(input, "api.example.com");
    await dialog.getByRole("button", { name: "Allow" }).click();
    await dialog
      .getByRole("switch", { name: "Allow requests to https://api.example.com" })
      .click({ force: true });
    await save.click();
    await expect.element(page.getByText("Allowed domains saved")).toBeVisible();
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({
      origins: [
        { origin: "https://fonts.example.com", allowConnect: false },
        { origin: "https://api.example.com", allowConnect: true },
      ],
    });
  });

  it("offers the settings to admins only", async () => {
    await renderApp("/w/acme", settings("editor"));
    await expect.element(page.getByRole("button", { name: "Members" })).toBeVisible();
    expect(page.getByRole("button", { name: "Settings" }).query()).toBeNull();
  });

  it("shows the name and allowed domains read-only to a non-admin", async () => {
    const { calls } = await renderApp("/w/acme/settings", {
      ...settings("editor"),
      [`GET ${ORIGINS}`]: jsonResponse({
        origins: [{ origin: "https://fonts.example.com", allowConnect: false }],
      }),
    });
    const dialog = page.getByRole("dialog", { name: "Workspace settings" });
    const section = dialog.getByRole("region", { name: "Name" });
    await expect.element(section.getByText("Acme")).toBeVisible();
    expect(section.getByRole("textbox").query()).toBeNull();
    await expect.element(dialog.getByText(/Only workspace admins can change/)).toBeVisible();
    await expect.element(dialog.getByRole("switch")).toBeDisabled();
    expect(dialog.getByRole("region", { name: "Activity" }).query()).toBeNull();
    expect(calls.some((call) => call.url === AUDIT)).toBe(false);
    expect(dialog.getByRole("button", { name: "Save" }).query()).toBeNull();
  });
});

describe("project page", () => {
  beforeEach(async () => {
    // The editor shell is a desktop layout.
    await page.viewport(1440, 900);
  });

  it("opens a project in the editor shell and offers rename and archive to an editor", async () => {
    await renderApp(`/p/${project().id}`, {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("editor")]),
      [`GET /projects/${project().id}`]: jsonResponse(project({ role: "editor" })),
    });
    await expect.element(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
    await expect.element(page.getByRole("link", { name: "Back to Acme" })).toBeInTheDocument();
    await page.getByRole("button", { name: "Main menu" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Archive" })).toBeVisible();
  });

  it("hides rename and archive from a viewer and explains a missing project", async () => {
    await renderApp(`/p/${project().id}`, {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("viewer")]),
      [`GET /projects/${project().id}`]: jsonResponse(project({ role: "viewer" })),
    });
    await expect.element(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
    await page.getByRole("button", { name: "Main menu" }).click();
    await expect.element(page.getByRole("menuitem", { name: "Sign out" })).toBeVisible();
    await expect.element(page.getByRole("menuitem", { name: "Rename" })).not.toBeInTheDocument();
    await expect.element(page.getByRole("menuitem", { name: "Archive" })).not.toBeInTheDocument();
  });

  it("shows a translated message when the project is forbidden", async () => {
    await renderApp("/p/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("viewer")]),
      "GET /projects/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb": errorResponse(403, "forbidden"),
    });
    await expect.element(page.getByText("You don't have permission to do this.")).toBeVisible();
  });
});

describe("members dialog keyboard", () => {
  it("closes on Escape and returns to the workspace home", async () => {
    await renderApp("/w/acme/members", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
      [`GET /workspaces/${WS}/projects`]: jsonResponse([]),
      [`GET /workspaces/${WS}/members`]: jsonResponse([ADA_MEMBER]),
    });
    const dialog = page.getByRole("dialog", { name: "Workspace members" });
    await expect.element(dialog).toBeVisible();
    await page.getByRole("textbox", { name: "Email address to invite" }).click();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Members" })).toBeVisible();
  });

  it("returns focus to the Members button when the dialog closes", async () => {
    await renderApp("/w/acme", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([workspace("admin")]),
      [`GET /workspaces/${WS}/projects`]: jsonResponse([]),
      [`GET /workspaces/${WS}/members`]: jsonResponse([ADA_MEMBER]),
    });
    const opener = page.getByRole("button", { name: "Members" });
    await opener.click();
    const dialog = page.getByRole("dialog", { name: "Workspace members" });
    await expect.element(dialog).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(opener.element());
  });
});
