import { expect, test } from "@playwright/test";

test.use({ locale: "en-US" });

test("switching language updates the page and persists across reload", async ({ page }) => {
  await page.goto("/login");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByText("Sign in to your workspace. No password to remember.")).toBeVisible();

  await page
    .getByRole("radiogroup", { name: "Language" })
    .getByRole("radio", { name: "IT" })
    .click();
  await expect(
    page.getByText("Accedi al tuo workspace. Nessuna password da ricordare."),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await expect(
    page.getByRole("radiogroup", { name: "Lingua" }).getByRole("radio", { name: "IT" }),
  ).toBeChecked();

  await page.reload();
  await expect(
    page.getByText("Accedi al tuo workspace. Nessuna password da ricordare."),
  ).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await expect(
    page.getByRole("radiogroup", { name: "Lingua" }).getByRole("radio", { name: "IT" }),
  ).toBeChecked();
});
