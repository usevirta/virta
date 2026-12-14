import { expect, test } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US" });

test("sign in, create a workspace and a project, rename, archive and show archived", async ({
  page,
  request,
}) => {
  const email = `e2e-ws-${Date.now()}@example.com`;
  const workspaceName = `Acme ${Date.now()}`;

  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));

  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(workspaceName);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/acme-/);
  await expect(page.getByRole("button", { name: "Switch workspace" })).toContainText(workspaceName);
  await expect(page.getByText("No projects yet")).toBeVisible();

  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Checkout");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("link", { name: "Checkout" })).toBeVisible();

  await page.getByRole("link", { name: "Checkout" }).click();
  await expect(page).toHaveURL(/\/p\/[0-9a-f-]{36}\?board=.+/);
  await expect(page.getByRole("heading", { level: 1, name: "Checkout" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Project editor" })).toBeVisible();

  // Rename and archive live in the editor's main menu.
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Payments");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Payments" })).toBeVisible();

  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(page.getByText("This project is archived")).toBeVisible();

  await page.getByRole("link", { name: /^Back to / }).click();
  await expect(page.getByText("No projects yet")).toBeVisible();
  await page.getByRole("radio", { name: "Archived" }).click();
  await expect(page.getByRole("link", { name: "Payments" })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("button", { name: "Switch workspace" })).toContainText(workspaceName);
});

test("members dialog: the creator is the only admin and cannot demote themselves", async ({
  page,
  request,
}) => {
  const email = `e2e-members-${Date.now()}@example.com`;
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));

  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Team ${Date.now()}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await page.getByRole("button", { name: "Members" }).click();

  const dialog = page.getByRole("dialog", { name: "Workspace members" });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "Email address to invite" })
    .fill("colleague@example.com");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(dialog.getByRole("combobox", { name: /^Role of colleague/ })).toBeVisible();

  const own = dialog.getByRole("combobox", { name: /^Role of (?!colleague)/ });
  await own.selectOption("viewer");
  await expect(dialog.getByText(/needs at least one admin/)).toBeVisible();

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/w\/team-[^/]+$/);
});
