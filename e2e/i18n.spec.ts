import { expect, test } from "@playwright/test";

test.use({ locale: "en-US" });

test("switching language updates the page and persists across reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.getByText("Design, prototype and ship from one canvas.")).toBeVisible();

  await page.getByLabel("Language").selectOption("it");
  await expect(page.getByText("Progetta, prototipa e pubblica da un'unica tela.")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await expect(page.getByLabel("Lingua")).toHaveValue("it");

  await page.reload();
  await expect(page.getByText("Progetta, prototipa e pubblica da un'unica tela.")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "it");
  await expect(page.getByLabel("Lingua")).toHaveValue("it");
});
