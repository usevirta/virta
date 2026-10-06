import { expect, test } from "@playwright/test";

test("web app opens", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Virta");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Virta");
});
