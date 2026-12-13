import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { createThumbnailCache, thumbnailCache } from "../canvas/frame/thumbnail-cache";
import { pngHeader } from "../canvas/frame/thumbnail-test-utils";
import { offlineStore } from "../collab/offline";
import { changeOfflineAccount } from "../collab/offline-session";
import { getI18n, LOCALE_STORAGE_KEY, setUserLocalePreference } from "../i18n";
import { errorResponse, jsonResponse } from "../test/fake-fetch";
import { renderApp } from "../test/render-app";

const ADA = {
  id: "u1",
  email: "ada@example.com",
  name: "Ada Lovelace",
  locale: null,
  avatarAssetId: null,
};
const SIGNED_OUT = errorResponse(401, "unauthenticated");
const PROVIDERS = jsonResponse({ methods: ["email", "google"], oidcDisplayName: null });

afterEach(async () => {
  await setUserLocalePreference(null);
  localStorage.removeItem(LOCALE_STORAGE_KEY);
  await getI18n().changeLanguage("en");
});

describe("routing and session", () => {
  it("redirects an unauthenticated visit of a protected route to the login screen", async () => {
    await renderApp("/", { "GET /auth/me": SIGNED_OUT, "GET /auth/config": PROVIDERS });
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Welcome back" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Google" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "GitHub" })).not.toBeInTheDocument();
  });

  it.each(["expired", "switched"])(
    "clears the previous account's replicas when the session is %s",
    async (reason) => {
      const previous = { ...ADA, id: crypto.randomUUID() };
      await changeOfflineAccount(previous);
      const cache = offlineStore(previous.id, "project", () => {
        throw new Error("Offline storage failed");
      });
      cache.save("page", { update: new Uint8Array([0, 0]), readOnly: false });
      expect(await cache.load("page")).toBeDefined();

      await renderApp("/", {
        "GET /auth/me": reason === "expired" ? SIGNED_OUT : jsonResponse(ADA),
        "GET /auth/config": PROVIDERS,
      });
      await expect.poll(() => cache.load("page")).toBeUndefined();
    },
  );

  it("lands a signed-in user on the home page with the top bar", async () => {
    await renderApp("/", { "GET /auth/me": jsonResponse(ADA) });
    await expect
      .element(page.getByRole("heading", { name: "Welcome, Ada Lovelace" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Account menu" })).toBeVisible();
    await expect.element(page.getByRole("combobox", { name: "Language" })).toBeVisible();
  });

  it("sends a signed-in user away from the login screen", async () => {
    await renderApp("/login", { "GET /auth/me": jsonResponse(ADA) });
    await expect
      .element(page.getByRole("heading", { name: "Welcome, Ada Lovelace" }))
      .toBeVisible();
  });

  it("shows a callback failure from the query string", async () => {
    await renderApp("/login?authError=oauth_email_unverified", {
      "GET /auth/me": SIGNED_OUT,
      "GET /auth/config": PROVIDERS,
    });
    await expect.element(page.getByText(/has no verified email address/)).toBeVisible();
  });

  it("ignores authError values outside the allowlist", async () => {
    await renderApp("/login?authError=%3Cb%3Ex", {
      "GET /auth/me": SIGNED_OUT,
      "GET /auth/config": PROVIDERS,
    });
    await expect.element(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await expect.element(page.getByText("<b>x")).not.toBeInTheDocument();
  });

  it("offers a retry when the session cannot be loaded", async () => {
    let attempts = 0;
    await renderApp("/", {
      "GET /auth/me": () => {
        attempts += 1;
        return attempts === 1 ? errorResponse(503, "internal") : jsonResponse(ADA);
      },
    });
    await expect.element(page.getByText("We can't reach Virta right now")).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Welcome, Ada Lovelace" }))
      .toBeVisible();
  });

  it("signs out from the account menu and returns to the login screen", async () => {
    // A frame thumbnail of Ada's, which must not outlive her session in this browser.
    const slot = {
      userId: ADA.id,
      workspaceId: "w1",
      projectId: "p1",
      pageId: "page1",
      snapshotId: null,
      viewport: { width: 400, height: 300 },
    };
    const source = { html: "<p>private</p>", css: "", js: "", managedCss: "" };
    await thumbnailCache.put(slot, { source }, pngHeader(10, 10));
    expect(thumbnailCache.get(slot)).not.toBeNull();

    const { calls } = await renderApp("/", {
      "GET /auth/me": jsonResponse(ADA),
      "POST /auth/logout": new Response(null, { status: 204 }),
      "GET /auth/config": PROVIDERS,
    });
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Welcome back" }))
      .toBeVisible();
    expect(calls.some((call) => call.method === "POST" && call.url === "/auth/logout")).toBe(true);
    expect(thumbnailCache.get(slot)).toBeNull();
    const nextSession = createThumbnailCache();
    await nextSession.load(slot);
    expect(nextSession.get(slot)).toBeNull();
  });

  it("applies the account language on sign-in and saves explicit choices", async () => {
    const { calls } = await renderApp("/", {
      "GET /auth/me": jsonResponse({ ...ADA, locale: "it" }),
      "PATCH /me/locale": jsonResponse({ locale: "en" }),
    });
    await expect
      .element(page.getByRole("heading", { name: "Benvenuto, Ada Lovelace" }))
      .toBeVisible();

    await page.getByRole("combobox", { name: "Lingua" }).selectOptions("en");
    await expect
      .element(page.getByRole("heading", { name: "Welcome, Ada Lovelace" }))
      .toBeVisible();
    await expect
      .poll(() => calls.find((call) => call.method === "PATCH"))
      .toMatchObject({ url: "/me/locale", body: { locale: "en" } });
  });

  it("keeps the chosen language and shows a toast when saving it fails", async () => {
    await renderApp("/", {
      "GET /auth/me": jsonResponse({ ...ADA, locale: "it" }),
      "PATCH /me/locale": errorResponse(500, "internal"),
    });
    await expect
      .element(page.getByRole("heading", { name: "Benvenuto, Ada Lovelace" }))
      .toBeVisible();
    await page.getByRole("combobox", { name: "Lingua" }).selectOptions("en");
    await expect
      .element(page.getByRole("heading", { name: "Welcome, Ada Lovelace" }))
      .toBeVisible();
    await expect
      .element(page.getByText(/couldn't save your language to your account/).first())
      .toBeInTheDocument();
  });

  it("switches the theme from the account menu", async () => {
    await renderApp("/", { "GET /auth/me": jsonResponse(ADA) });
    const before = document.documentElement.dataset["theme"];
    await page.getByRole("button", { name: "Account menu" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Dark theme" }).click();
    await expect.poll(() => document.documentElement.dataset["theme"]).not.toBe(before);
  });
});
