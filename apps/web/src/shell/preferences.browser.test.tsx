import { defaultCommentSettings, CommentSettingsPatch } from "@virta/schema/comment-settings";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { jsonResponse, type FakeCall } from "../test/fake-fetch";
import { renderApp } from "../test/render-app";
import { MODE_STORAGE_KEY } from "./ui-prefs";

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  name: "Ada Lovelace",
  locale: null,
  avatarAssetId: null,
};
const WORKSPACE = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  name: "Acme",
  slug: "acme",
  role: "admin",
  createdAt: "2026-10-01T10:00:00.000Z",
};
const PROJECT = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  workspaceId: WORKSPACE.id,
  name: "Checkout",
  slug: "checkout",
  rootDocId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  role: "admin",
  createdAt: "2026-10-02T10:00:00.000Z",
  archivedAt: null,
};

function routes(uiPrefs: unknown) {
  return {
    "GET /me/notification-settings": jsonResponse(defaultCommentSettings),
    "PATCH /me/notification-settings": (call: FakeCall) =>
      jsonResponse({ ...defaultCommentSettings, ...CommentSettingsPatch.parse(call.body) }),
    "GET /auth/me": jsonResponse({ ...USER, uiPrefs }),
    "GET /workspaces": jsonResponse([WORKSPACE]),
    [`GET /projects/${PROJECT.id}`]: jsonResponse(PROJECT),
    "PATCH /me/preferences": (call: FakeCall) =>
      jsonResponse({ mode: "classic", theme: "system", ...(call.body as object) }),
  };
}

const appMode = () => document.querySelector<HTMLElement>(".v-app")?.dataset["mode"];
const patches = (calls: FakeCall[]) =>
  calls.filter((call) => call.method === "PATCH" && call.url === "/me/preferences");

beforeEach(async () => {
  await page.viewport(1440, 900);
});

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
});

describe("interface preferences of the account", () => {
  it("opens the editor in the saved mode and theme, over a different local cache", async () => {
    localStorage.setItem(MODE_STORAGE_KEY, "classic");
    localStorage.setItem("virta.theme", "light");
    await renderApp(`/p/${PROJECT.id}`, routes({ mode: "focus", theme: "dark" }));
    await expect.element(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
    expect(appMode()).toBe("focus");
    await expect.poll(() => document.documentElement.dataset["theme"]).toBe("dark");
    // The cache now matches the account for the next first paint.
    expect(localStorage.getItem(MODE_STORAGE_KEY)).toBe("focus");
    expect(localStorage.getItem("virta.theme")).toBe("dark");
  });

  it("uses Classic and the system theme for a user without saved preferences", async () => {
    await renderApp(`/p/${PROJECT.id}`, routes(null));
    await expect.element(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
    expect(appMode()).toBe("classic");
  });

  it("saves the mode switch and the theme button to the account", async () => {
    const { calls } = await renderApp(`/p/${PROJECT.id}`, routes(null));
    await page.getByRole("radio", { name: "Focus" }).click();
    await expect.poll(appMode).toBe("focus");
    await expect.poll(() => patches(calls).map((call) => call.body)).toEqual([{ mode: "focus" }]);

    await page.getByRole("button", { name: "Dark theme" }).click();
    await expect.poll(() => document.documentElement.dataset["theme"]).toBe("dark");
    expect(patches(calls).at(-1)?.body).toEqual({ theme: "dark" });
  });

  it("changes immediate channels and digest frequency from account preferences", async () => {
    const { calls } = await renderApp(`/p/${PROJECT.id}`, routes(null));
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitem", { name: "Preferences" }).click();
    const modal = page.getByRole("dialog", { name: "Preferences" });
    const mention = modal.getByRole("switch", { name: "Mentions · Email" });
    await expect.element(mention).toBeChecked();
    await mention.click({ force: true });
    await expect.element(mention).not.toBeChecked();
    const hour = modal.getByRole("combobox", { name: "Send at (UTC)" });
    await hour.selectOptions("12");
    await expect.element(hour).toHaveValue("12");
    await modal.getByText("Hourly", { exact: true }).click();
    await expect.element(hour).toBeDisabled();
    await modal.getByText("Off", { exact: true }).click();
    await expect
      .poll(() =>
        calls
          .filter((c) => c.method === "PATCH" && c.url === "/me/notification-settings")
          .map((c) => c.body),
      )
      .toEqual([{ mentionEmail: false }, { hour: 12 }, { digest: "hourly" }, { digest: "off" }]);
  });

  it("changes language, theme and mode from the Preferences dialog", async () => {
    const { calls } = await renderApp(`/p/${PROJECT.id}`, routes(null));
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitem", { name: "Preferences" }).click();
    const dialog = page.getByRole("dialog", { name: "Preferences" });
    await expect.element(dialog).toBeVisible();
    await expect.element(dialog.getByText("ada@example.com")).toBeVisible();

    await dialog.getByRole("radio", { name: "Dark" }).click();
    await expect.poll(() => document.documentElement.dataset["theme"]).toBe("dark");
    await expect.element(dialog.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(patches(calls).at(-1)?.body).toEqual({ theme: "dark" });

    await dialog.getByRole("radio", { name: "Focus" }).click();
    await expect.poll(appMode).toBe("focus");
    expect(patches(calls).at(-1)?.body).toEqual({ mode: "focus" });
    // The dialog stays open across the mode switch.
    await expect.element(dialog).toBeVisible();

    await dialog.getByRole("button", { name: "Done" }).click();
    await expect.element(dialog).not.toBeInTheDocument();
  });
});
