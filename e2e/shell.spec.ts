import { expect, test, type Page } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 } });

async function signIn(page: Page, request: Parameters<typeof magicLinkFor>[0], email: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
}

const mode = (page: Page) => page.locator(".v-app").getAttribute("data-mode");

test("the editor mode and theme are saved to the account and follow the user to another browser", async ({
  page,
  request,
  browser,
}) => {
  await signIn(page, request, `e2e-shell-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${Date.now()}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/studio-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Checkout");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Checkout" }).click();

  const editor = page.getByRole("region", { name: "Project editor" });
  await expect(editor.getByRole("textbox", { name: "Name of the first board" })).toHaveValue(
    "Board 1",
  );
  await expect(editor.getByRole("status")).toHaveText("Saved");
  expect(await mode(page)).toBe("classic");

  // The shortcut works with focus in a text field.
  const saved = page.waitForResponse(
    (response) => response.url().endsWith("/me/preferences") && response.ok(),
  );
  await editor.getByRole("textbox", { name: "Name of the first board" }).focus();
  await page.keyboard.press("ControlOrMeta+Backslash");
  await expect(page.locator(".v-app")).toHaveAttribute("data-mode", "focus");
  await saved;
  // The canvas content stays mounted: the board name field keeps its value.
  await expect(editor.getByRole("textbox", { name: "Name of the first board" })).toHaveValue(
    "Board 1",
  );

  const themeSaved = page.waitForResponse(
    (response) => response.url().endsWith("/me/preferences") && response.ok(),
  );
  await page.getByRole("button", { name: "Dark theme" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await themeSaved;

  // Another browser with the same session but no local cache opens in the saved mode and theme.
  const state = await page.context().storageState();
  const other = await browser.newContext({
    storageState: { cookies: state.cookies, origins: [] },
    colorScheme: "light",
    viewport: { width: 1440, height: 900 },
  });
  try {
    const peer = await other.newPage();
    await peer.goto(page.url());
    await expect(peer.getByRole("region", { name: "Project editor" })).toBeVisible();
    await expect(peer.locator(".v-app")).toHaveAttribute("data-mode", "focus");
    await expect(peer.locator("html")).toHaveAttribute("data-theme", "dark");

    // Switching back from the mode switch is saved too.
    const peerSaved = peer.waitForResponse(
      (response) => response.url().endsWith("/me/preferences") && response.ok(),
    );
    await peer.getByRole("radio", { name: "Classic" }).click();
    await expect(peer.locator(".v-app")).toHaveAttribute("data-mode", "classic");
    await peerSaved;
  } finally {
    await other.close();
  }

  // The first browser picks up the change made in the other one on reload.
  await page.reload();
  await expect(page.locator(".v-app")).toHaveAttribute("data-mode", "classic");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
