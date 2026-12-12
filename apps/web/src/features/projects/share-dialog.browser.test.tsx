import { beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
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
const LENA = {
  userId: "33333333-3333-4333-8333-333333333333",
  email: "lena@northwind.io",
  name: "Lena Fischer",
  avatarAssetId: null,
  permission: "comment",
};
const MEMBERS = [
  { userId: ADA.id, email: ADA.email, name: ADA.name, avatarAssetId: null, role: "admin" },
  {
    userId: "22222222-2222-4222-8222-222222222222",
    email: "bob@example.com",
    name: "Bob Stone",
    avatarAssetId: null,
    role: "editor",
  },
];

function workspace(role: string) {
  return { id: WS, name: "Acme", slug: "acme", role, createdAt: "2026-10-01T10:00:00.000Z" };
}

function project(role: string) {
  return {
    id: PID,
    workspaceId: WS,
    name: "Checkout",
    slug: "checkout",
    rootDocId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    role,
    createdAt: "2026-10-02T10:00:00.000Z",
    archivedAt: null,
  };
}

function routes(role: string, extra: Record<string, unknown> = {}) {
  return {
    "GET /auth/me": jsonResponse(ADA),
    "GET /workspaces": jsonResponse([workspace(role)]),
    [`GET /projects/${PID}`]: jsonResponse(project(role)),
    [`GET /projects/${PID}/share-links`]: jsonResponse([]),
    [`GET /projects/${PID}/guests`]: jsonResponse([LENA]),
    [`GET /workspaces/${WS}/members`]: jsonResponse(MEMBERS),
    [`GET /projects/${PID}/overrides`]: jsonResponse([]),
    ...extra,
  } as Parameters<typeof renderApp>[1];
}

async function openShare() {
  await page.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Share Checkout" });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("share dialog", () => {
  it("labels anonymous authors alongside their names in project threads", async () => {
    const path = "/projects/" + PID + "/threads";
    await renderApp(
      "/p/" + PID,
      routes("admin", {
        ["GET " + path]: jsonResponse([{ id: WS }]),
        ["GET " + path + "/" + WS]: jsonResponse({
          comments: [
            {
              id: PID,
              authorName: "Lena",
              guest: true,
              body: { nodes: [{ type: "text", text: "Looks good" }] },
            },
          ],
        }),
      }),
    );
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitem", { name: "Project comments" }).click();
    const article = page.getByRole("dialog", { name: "Project comments" }).getByRole("article");
    await expect.element(article.getByText("Lena", { exact: true })).toBeVisible();
    await expect.element(article.getByText("Guest", { exact: true })).toBeVisible();
    await expect.element(article.getByText("Looks good")).toBeVisible();
  });
  it("makes the project scope of a prototype start clear in the link list", async () => {
    await renderApp(
      "/p/" + PID,
      routes("admin", {
        ["GET /projects/" + PID + "/share-links"]: jsonResponse([
          {
            id: WS,
            permission: "comment",
            protected: false,
            allowAnonymous: true,
            prototype: true,
            expiresAt: null,
          },
        ]),
      }),
    );
    const dialog = await openShare();
    await expect
      .element(dialog.getByText("Comment across the whole project"))
      .toHaveClass("v-badge--accent");
    await expect.element(dialog.getByText("Opens in prototype")).toBeVisible();
  });
  it("creates a password-protected view link, shows it once and revokes it", async () => {
    const route = "/projects/" + PID + "/share-links";
    const { calls } = await renderApp(
      "/p/" + PID,
      routes("admin", {
        ["POST " + route]: jsonResponse({
          id: WS,
          permission: "view",
          protected: true,
          allowAnonymous: false,
          prototype: false,
          expiresAt: null,
          token: "x".repeat(43),
        }),
        ["DELETE " + route + "/" + WS]: new Response(null, { status: 204 }),
      }),
    );
    const dialog = await openShare();
    await dialog.getByRole("button", { name: "New link" }).click();
    await dialog.getByRole("switch", { name: "Password" }).click();
    await expect.element(dialog.getByText(/permissions apply to the whole project/)).toBeVisible();
    const password = dialog.getByPlaceholder("At least 8 characters");
    await password.fill("short");
    await expect.element(dialog.getByRole("button", { name: "Create link" })).toBeDisabled();
    await password.fill("long secret");
    await dialog.getByRole("button", { name: "Create link" }).click();
    await expect.element(dialog.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
    expect(
      calls.find((c) => c.method === "POST" && !c.url.endsWith("/thumbnails"))?.body,
    ).toMatchObject({
      permission: "view",
      password: "long secret",
    });
    await expect.element(dialog.getByText("View whole project")).toBeVisible();
    await dialog.getByRole("button", { name: "Revoke" }).click();
    await expect.element(dialog.getByText(/No share links yet/)).toBeVisible();
  });
  it("lists who has access and invites a guest with a permission", async () => {
    const invited = {
      ...LENA,
      userId: "44444444-4444-4444-8444-444444444444",
      email: "client@northwind.io",
      name: "client",
      permission: "view",
    };
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("admin", {
        [`POST /projects/${PID}/guests`]: jsonResponse(invited, { status: 201 }),
      }),
    );
    const dialog = await openShare();
    await expect
      .element(dialog.getByText("2 people · access follows their workspace role"))
      .toBeVisible();
    await expect.element(dialog.getByText("lena@northwind.io")).toBeVisible();
    await expect
      .element(dialog.getByRole("combobox", { name: "Permission of Lena Fischer" }))
      .toHaveValue("comment");

    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect.element(dialog.getByText("Enter an email address.")).toBeVisible();
    await dialog.getByRole("textbox", { name: "Guest email address" }).fill("nope");
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect.element(dialog.getByText("“nope” is not a valid email address.")).toBeVisible();
    expect(calls.some((call) => call.method === "POST" && !call.url.endsWith("/thumbnails"))).toBe(
      false,
    );

    await dialog
      .getByRole("textbox", { name: "Guest email address" })
      .fill(" client@northwind.io ");
    await dialog
      .getByRole("combobox", { name: "Permission for the new guest" })
      .selectOptions("view");
    await expect.element(dialog.getByText("Can see the board and the prototype")).toBeVisible();
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect.element(page.getByText("Invitation sent to client@northwind.io")).toBeVisible();
    const post = calls.find((call) => call.method === "POST" && !call.url.endsWith("/thumbnails"));
    expect(post?.body).toEqual({ email: "client@northwind.io", permission: "view" });
  });

  it("says when the person already has access", async () => {
    await renderApp(
      `/p/${PID}`,
      routes("editor", { [`POST /projects/${PID}/guests`]: errorResponse(409, "conflict") }),
    );
    const dialog = await openShare();
    await dialog.getByRole("textbox", { name: "Guest email address" }).fill("bob@example.com");
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect.element(dialog.getByText("bob@example.com already has access.")).toBeVisible();
  });

  it("changes a guest's permission and removes a guest", async () => {
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("admin", {
        [`PATCH /projects/${PID}/guests/${LENA.userId}`]: (call: FakeCall) =>
          jsonResponse({ ...LENA, ...(call.body as object) }),
        [`DELETE /projects/${PID}/guests/${LENA.userId}`]: new Response(null, { status: 204 }),
      }),
    );
    const dialog = await openShare();
    await dialog
      .getByRole("combobox", { name: "Permission of Lena Fischer" })
      .selectOptions("edit");
    await expect.element(page.getByText("Permission set to Edit")).toBeVisible();
    expect(calls.find((call) => call.method === "PATCH")?.body).toEqual({ permission: "edit" });

    await dialog.getByRole("button", { name: "Remove Lena Fischer" }).click();
    await expect.element(page.getByText("Access removed for Lena Fischer")).toBeVisible();
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

  it("is read-only for a viewer", async () => {
    await renderApp(`/p/${PID}`, routes("viewer"));
    const dialog = await openShare();
    await expect
      .element(dialog.getByText("Viewers can't share this project. Ask an editor or an admin."))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("textbox", { name: "Guest email address" }))
      .toBeDisabled();
    await expect.element(dialog.getByRole("button", { name: "Invite" })).toBeDisabled();
    await expect
      .element(dialog.getByRole("combobox", { name: "Permission of Lena Fischer" }))
      .toBeDisabled();
    await expect
      .element(dialog.getByRole("button", { name: "Remove Lena Fischer" }))
      .toBeDisabled();
  });

  it("does not offer sharing to a guest", async () => {
    await renderApp(`/p/${PID}`, {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": jsonResponse([]),
      [`GET /projects/${PID}`]: jsonResponse(project("guest-edit")),
    });
    await expect.element(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Share", exact: true })).toBeDisabled();
  });
});

describe("member restrictions in the share dialog", () => {
  const BOB = MEMBERS[1]?.userId ?? "";

  it("shows each member's effective role and lets an admin restrict and lift", async () => {
    let overrides: unknown[] = [];
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("admin", {
        [`GET /projects/${PID}/overrides`]: () => jsonResponse(overrides),
        [`PUT /projects/${PID}/overrides/${BOB}`]: (call: FakeCall) => {
          overrides = [{ userId: BOB, ...(call.body as object) }];
          return jsonResponse(overrides[0]);
        },
        [`DELETE /projects/${PID}/overrides/${BOB}`]: () => {
          overrides = [];
          return new Response(null, { status: 204 });
        },
      }),
    );
    const dialog = await openShare();
    const bob = dialog.getByRole("combobox", { name: "Access of Bob Stone on this project" });
    await expect.element(bob).toHaveValue("editor");
    await expect
      .element(dialog.getByRole("combobox", { name: "Access of Ada Lovelace on this project" }))
      .toHaveValue("admin");

    await bob.selectOptions("viewer");
    await expect
      .element(page.getByText("Bob Stone is limited to Viewer on Checkout"))
      .toBeVisible();
    expect(calls.find((call) => call.method === "PUT")?.body).toEqual({ role: "viewer" });
    await expect.element(dialog.getByText("Restricted")).toBeVisible();
    await expect.element(dialog.getByText("Editor in the workspace")).toBeVisible();
    await expect.element(bob).toHaveValue("viewer");

    await bob.selectOptions("editor");
    await expect.element(page.getByText("Restriction removed for Bob Stone")).toBeVisible();
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
    await expect.element(dialog.getByText("Restricted")).not.toBeInTheDocument();
  });

  it("explains that raising a role needs a guest invitation", async () => {
    await renderApp(
      `/p/${PID}`,
      routes("admin", {
        [`PUT /projects/${PID}/overrides/${BOB}`]: jsonResponse(
          {
            error: {
              code: "validation",
              message: "validation",
              details: { issues: [{ path: ["role"], code: "override_not_lower", message: "x" }] },
            },
          },
          { status: 400 },
        ),
      }),
    );
    const dialog = await openShare();
    await dialog
      .getByRole("combobox", { name: "Access of Bob Stone on this project" })
      .selectOptions("viewer");
    await expect
      .element(
        dialog.getByText(
          "A restriction can only lower access. To give Bob Stone more access on this project, invite them as a guest.",
        ),
      )
      .toBeVisible();
  });

  it("shows effective roles read-only to a non-admin", async () => {
    await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /projects/${PID}/overrides`]: jsonResponse([{ userId: BOB, role: "viewer" }]),
      }),
    );
    const dialog = await openShare();
    await expect.element(dialog.getByText("Restricted")).toBeVisible();
    await expect
      .element(dialog.getByRole("combobox", { name: "Access of Bob Stone on this project" }))
      .not.toBeInTheDocument();
    await expect
      .element(
        dialog.getByRole("list", { name: "Workspace members on this project" }).getByText("Viewer"),
      )
      .toBeVisible();
  });
});
