import { randomUUID } from "node:crypto";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { magicLinkFor } from "./mail";

export const test = base.extend<{ newProject: (prefix: string) => Promise<void> }>({
  newProject: async ({ page, request }, use) => {
    const run = randomUUID();
    const email = `editor-${run}@example.com`;
    await page.goto("/login");
    await page.getByRole("textbox", { name: "Work email" }).fill(email);
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
    await page.goto(await magicLinkFor(request, email));
    await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
    await page.getByRole("button", { name: "Create workspace" }).click();
    await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${run}`);
    await page.getByRole("button", { name: "Create workspace" }).last().click();
    await expect(page).toHaveURL(/\/w\/studio-/);
    const workspace = page.url();
    const archives: string[] = [];
    await use(async (prefix) => {
      if (page.url() !== workspace) await page.goto(workspace);
      const name = `${prefix} ${run}`;
      await page.getByRole("button", { name: "New project" }).first().click();
      await page.getByRole("textbox", { name: "Project name" }).fill(name);
      const created = page.waitForResponse(
        (r) => r.request().method() === "POST" && /\/workspaces\/[^/]+\/projects$/.test(r.url()),
      );
      await page.getByRole("button", { name: "Create project" }).click();
      const response = await created;
      expect(response.status()).toBe(201);
      const { id } = (await response.json()) as { id: string };
      archives.push(new URL(`/projects/${id}/archive`, response.url()).href);
      await page.getByRole("link", { name }).click();
      const editor = page.getByRole("region", { name: "Project editor" });
      await expect(editor.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    });
    await Promise.all(
      archives.map(async (url) => {
        await expect(await page.request.post(url)).toBeOK();
      }),
    );
  },
});

export const editorOptions = {
  locale: "en-US",
  viewport: { width: 1440, height: 900 },
  actionTimeout: 15_000,
};

export async function writeTab(page: Page, tab: "HTML" | "CSS" | "JS", text: string) {
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  await page.getByRole("tab", { name: tab, exact: true }).click();
  const editor = page.getByTestId("code-editor");
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30_000 });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
}

export async function addFrame(page: Page, html: string) {
  await page.getByRole("button", { name: "New page", exact: true }).click();
  const name = page.getByRole("textbox", { name: "Page name" });
  await name.fill("Brand");
  await name.press("Enter");
  const row = page.getByRole("button", { name: "Screen: Brand", exact: true });
  await row.dragTo(page.locator(".cv"), { targetPosition: { x: 120, y: 120 } });
  const frames = page.locator("[data-node-type=frame]");
  await expect(frames.getByText("Desktop 1440")).toBeVisible();
  const box = await frames.boundingBox();
  if (!box) throw new Error("Missing frame");
  await page.mouse.click(box.x + box.width / 2, box.y + 40);
  await writeTab(page, "HTML", html);
  return frames.first().locator("iframe").contentFrame();
}

export async function editElement(page: Page, element: Locator) {
  await expect(element).toBeVisible({ timeout: 15_000 });
  const box = await element.boundingBox();
  if (!box) throw new Error("Missing frame element");
  await page.mouse.dblclick(box.x + 4, box.y + box.height / 2);
  await page.getByRole("tab", { name: "Design", exact: true }).click();
}

export async function openTokens(page: Page) {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Variables & styles" }).click();
  const drawer = page.getByRole("dialog", { name: "Variables & styles" });
  await expect(drawer).toBeVisible();
  return drawer;
}

export async function closeDrawer(drawer: Locator) {
  await drawer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(drawer).toBeHidden();
}
