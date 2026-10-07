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

test("a frame is duplicated as breakpoints and as a page from its context menu", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const run = Date.now();
  await signIn(page, request, `e2e-frame-dup-${run}@example.com`);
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
  const canvas = editor.locator(".cv");
  await editor
    .getByRole("button", { name: "Screen: Pricing", exact: true })
    .dragTo(canvas, { targetPosition: { x: 300, y: 200 } });
  await expect(frames(page)).toHaveCount(1);
  const origin = await canvas.boundingBox();
  if (!origin) throw new Error("The canvas is not on screen");

  // The default breakpoints are desktop, tablet and mobile: two more frames appear.
  await page.mouse.click(origin.x + 420, origin.y + 320, { button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate as breakpoint" }).click();
  await expect(frames(page)).toHaveCount(3);
  await expect(frames(page).getByText("Tablet 768")).toBeVisible();
  await expect(frames(page).getByText("Mobile 390")).toBeVisible();

  // Duplicate page forks the page and adds a frame of the fork next to the original.
  await page.mouse.click(origin.x + 420, origin.y + 320, { button: "right" });
  await page.getByRole("menuitem", { name: "Duplicate page" }).click();
  await expect(frames(page)).toHaveCount(4);
  await expect(editor.getByRole("button", { name: "Screen: Pricing copy" })).toBeVisible();
  await expect(frames(page).getByText("Pricing copy")).toBeVisible();
});
