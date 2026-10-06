import { expect, test } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US" });

test("magic link sign-in, home and sign-out", async ({ page, request }) => {
  const email = `e2e-${Date.now()}@example.com`;

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);

  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  const title = page.getByRole("heading", { level: 1, name: "Check your inbox" });
  await expect(title).toBeVisible();
  await expect(title).toBeFocused();

  await page.goto(await magicLinkFor(request, email));
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();

  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1, name: "Welcome back" })).toBeVisible();

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
});

test("a failed OAuth callback is explained on the login screen", async ({ page }) => {
  await page.goto("/login?authError=oauth_denied");
  await expect(page.getByText("Sign-in was cancelled at the provider.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});
