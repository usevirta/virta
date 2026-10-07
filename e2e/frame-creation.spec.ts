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

const frames = (page: Page) => page.locator("[data-node-type=frame]");

test("frames are created from a dropped page and with the frame tool", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const run = Date.now();
  await signIn(page, request, `e2e-frame-create-${run}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Frames ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/frames-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Storefront");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Storefront" }).click();
  const editor = page.getByRole("region", { name: "Project editor" });
  await expect(editor.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  await editor.getByRole("button", { name: "New page", exact: true }).click();
  const name = editor.getByRole("textbox", { name: "Page name" });
  await name.fill("Pricing");
  await name.press("Enter");
  const row = editor.getByRole("button", { name: "Screen: Pricing", exact: true });
  await expect(row).toBeVisible();

  // Dragging the page onto the board creates a frame at the drop point.
  const canvas = editor.locator(".cv");
  await row.dragTo(canvas, { targetPosition: { x: 300, y: 200 } });
  await expect(frames(page)).toHaveCount(1);
  await expect(frames(page).getByText("Pricing", { exact: true })).toBeVisible();
  await expect(frames(page).getByText("Desktop 1440")).toBeVisible();

  // The frame tool draws a frame of the dragged size and creates a new empty page for it.
  await page.keyboard.press("f");
  const origin = await canvas.boundingBox();
  if (!origin) throw new Error("The canvas is not on screen");
  await page.mouse.move(origin.x + 300, origin.y + 650);
  await page.mouse.down();
  await page.mouse.move(origin.x + 700, origin.y + 780, { steps: 6 });
  await page.mouse.up();
  await expect(frames(page)).toHaveCount(2);
  await expect(editor.getByRole("button", { name: "Screen: Page 2", exact: true })).toBeVisible();
  await expect(frames(page).getByText("Custom 400")).toBeVisible();
});

test("project settings edit the breakpoints and frames follow the width", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const run = Date.now();
  await signIn(page, request, `e2e-breakpoints-${run}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Breakpoints ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/breakpoints-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Storefront");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Storefront" }).click();
  const editor = page.getByRole("region", { name: "Project editor" });
  await expect(editor.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  await editor.getByRole("button", { name: "New page", exact: true }).click();
  const name = editor.getByRole("textbox", { name: "Page name" });
  await name.fill("Pricing");
  await name.press("Enter");
  const canvas = editor.locator(".cv");
  await editor
    .getByRole("button", { name: "Screen: Pricing", exact: true })
    .dragTo(canvas, { targetPosition: { x: 200, y: 200 } });
  await expect(frames(page)).toHaveCount(1);

  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Project settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Project settings" });
  await expect(dialog.getByRole("group", { name: "Desktop" })).toBeVisible();
  const width = dialog.getByRole("group", { name: "Desktop" }).getByLabel("Width", { exact: true });
  await width.fill("1280");
  await width.press("Enter");
  await page.keyboard.press("Escape");
  await expect(frames(page).getByText("Desktop 1280")).toBeVisible();
});
