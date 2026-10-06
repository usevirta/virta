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

test("pages are created, renamed, duplicated and deleted from the panel", async ({
  page,
  request,
}) => {
  await signIn(page, request, `e2e-pages-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${Date.now()}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/studio-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Checkout");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Checkout" }).click();
  const editor = page.getByRole("region", { name: "Project editor" });
  await expect(editor.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  await editor.getByRole("button", { name: "New page", exact: true }).click();
  const name = editor.getByRole("textbox", { name: "Page name" });
  await expect(name).toHaveValue("Page 1");
  await name.fill("Pricing");
  await name.press("Enter");
  await expect(editor.getByRole("button", { name: "Screen: Pricing", exact: true })).toBeVisible();

  await editor.getByRole("button", { name: "Page actions: Pricing", exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(editor.getByRole("button", { name: "Screen: Pricing copy" })).toBeVisible();

  await editor.getByRole("button", { name: "Page actions: Pricing copy" }).click();
  await page.getByRole("menuitem", { name: "Delete page" }).click();
  await page
    .getByRole("dialog", { name: "Delete this page?" })
    .getByRole("button", { name: "Delete page" })
    .click();
  await expect(editor.getByRole("button", { name: "Screen: Pricing copy" })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Screen: Pricing", exact: true })).toBeVisible();
});
