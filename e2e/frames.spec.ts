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

/** Replaces the text of a code editor tab; inserted as one input so Monaco adds no closers. */
async function writeTab(page: Page, tab: "HTML" | "CSS" | "JS", text: string) {
  await page.getByRole("tab", { name: tab, exact: true }).click();
  const editor = page.getByTestId("code-editor");
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30_000 });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText(text);
}

const nodeHeight = (page: Page) =>
  page.evaluate(`(() => {
    const project = window.__virtaDev.project;
    const boards = project.doc.getMap("boards");
    const board = boards.get([...boards.keys()][0]);
    return board.get("nodes").get("frame0000001").get("h");
  })()`);

test("a frame renders its page live: html reloads, css hot-swaps, auto height follows", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const run = Date.now();
  await signIn(page, request, `e2e-frames-${run}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Frames ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/frames-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Storefront");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Storefront" }).click();
  const shell = page.getByRole("region", { name: "Project editor" });
  await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  await shell.getByRole("button", { name: "New page", exact: true }).click();
  const name = shell.getByRole("textbox", { name: "Page name" });
  await name.fill("Pricing");
  await name.press("Enter");
  await expect(shell.getByRole("button", { name: "Screen: Pricing", exact: true })).toBeVisible();

  // A frame showing the page (frame creation from the UI comes with M1-22).
  await page.evaluate(`(async () => {
    const { ops } = window.__virtaDev;
    const project = window.__virtaDev.project;
    const boardId = Object.keys(project.doc.getMap("boards").toJSON())[0];
    const [pageId] = Object.entries(project.doc.getMap("pages").toJSON())[0];
    ops.createNode(project, boardId, {
      id: "frame0000001", type: "frame", name: "Pricing", x: 0, y: 40, w: 480, h: 200,
      rotation: 0, locked: false, pageId, snapshotId: null,
      viewport: { width: 480, height: "auto" }, clip: true,
    });
  })()`);
  const frameNode = page.locator("[data-node-id=frame0000001]");
  await expect(frameNode.getByText("Pricing", { exact: true })).toBeVisible();
  await expect(frameNode.getByText("Custom 480")).toBeVisible();
  const iframe = frameNode.locator("iframe");
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");
  const content = page.frameLocator("[data-node-id=frame0000001] iframe");

  // Select the frame and open its code: the editor takes the page lock.
  const box = await frameNode.boundingBox();
  if (!box) throw new Error("The frame is not on screen");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByRole("tab", { name: "Code", exact: true }).click();

  await test.step("html written by the lock holder renders in the frame", async () => {
    await writeTab(
      page,
      "HTML",
      '<main style="padding: 24px"><h1>Hello frame</h1><div style="height: 600px"></div></main>',
    );
    await expect(content.getByRole("heading", { name: "Hello frame" })).toBeVisible({
      timeout: 15_000,
    });
  });

  await test.step("auto height grows to the content and the lock holder stores it", async () => {
    await expect.poll(() => nodeHeight(page), { timeout: 15_000 }).toBeGreaterThan(600);
    const height = (await nodeHeight(page)) as number;
    const card = await frameNode.locator(".nd-frame").boundingBox();
    expect(Math.abs((card?.height ?? 0) - height)).toBeLessThanOrEqual(1);
  });

  await test.step("a css edit hot-swaps the sheet without reloading the document", async () => {
    await writeTab(page, "JS", "document.body.dataset.loadedAt = String(Math.random());");
    await expect(content.locator("body")).toHaveAttribute("data-loaded-at", /\d/, {
      timeout: 15_000,
    });
    const loadedAt = await content.locator("body").getAttribute("data-loaded-at");
    await writeTab(page, "CSS", "h1 { color: rgb(255, 0, 0); }");
    await expect(content.getByRole("heading", { name: "Hello frame" })).toHaveCSS(
      "color",
      "rgb(255, 0, 0)",
      { timeout: 15_000 },
    );
    // Well past the reload debounce: still the same document.
    await page.waitForTimeout(1000);
    await expect(content.locator("body")).toHaveAttribute("data-loaded-at", loadedAt ?? "");
  });

  await test.step("a page error shows the badge with the error on hover", async () => {
    await writeTab(page, "JS", "throw new Error('Pricing table failed');");
    const badge = frameNode.getByRole("img", { name: "1 JavaScript error in the page" });
    await expect(badge).toBeVisible({ timeout: 15_000 });
    // The selection surface only steps aside once the pointer is over the badge.
    await badge.hover({ force: true });
    await badge.hover();
    await expect(page.getByRole("tooltip")).toContainText("Pricing table failed");
  });
});
