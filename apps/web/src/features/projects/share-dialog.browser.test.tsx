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
    "GET /workspaces": jsonResponse([workspace(role === "admin" ? "admin" : role)]),
    [`GET /projects/${PID}`]: jsonResponse(project(role)),
    [`GET /projects/${PID}/guests`]: jsonResponse([LENA]),
    [`GET /workspaces/${WS}/members`]: jsonResponse(MEMBERS),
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
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    await dialog
      .getByRole("textbox", { name: "Guest email address" })
      .fill(" client@northwind.io ");
    await dialog
      .getByRole("combobox", { name: "Permission for the new guest" })
      .selectOptions("view");
    await expect.element(dialog.getByText("Can see the board and the prototype")).toBeVisible();
    await dialog.getByRole("button", { name: "Invite" }).click();
    await expect.element(page.getByText("Invitation sent to client@northwind.io")).toBeVisible();
    const post = calls.find((call) => call.method === "POST");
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
