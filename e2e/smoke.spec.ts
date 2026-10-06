import { expect, test } from "@playwright/test";

test("web app opens and sends a visitor to the login screen", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Virta");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome back");
});
