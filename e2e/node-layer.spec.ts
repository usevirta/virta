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

/**
 * Runs `body` in the page with the open project and the node-ops module (dev server module graph,
 * the same instance the app uses). The body is source text: the app's types are not visible here.
 */
async function inApp(page: Page, body: string): Promise<void> {
  await page.evaluate(`(async () => {
    const ops = await import("/src/doc/node-ops.ts");
    const project = window.__virtaDev.project;
    const boardId = Object.keys(project.doc.getMap("boards").toJSON())[0];
    ${body}
  })()`);
}

async function seedFrames(
  page: Page,
  frames: { id: string; name: string; x: number; y: number }[],
) {
  await inApp(
    page,
    `for (const f of ${JSON.stringify(frames)}) {
      ops.createNode(project, boardId, {
        id: f.id, type: "frame", name: f.name, x: f.x, y: f.y, w: 360, h: 240, rotation: 0,
        locked: false, pageId: "page00000001", snapshotId: null,
        viewport: { width: 360, height: 240 }, clip: true,
      });
    }`,
  );
}

async function moveFrame(page: Page, id: string, x: number) {
  await inApp(page, `ops.moveNode(project, boardId, ${JSON.stringify(id)}, { x: ${x}, y: 0 });`);
}

test("the board draws nodes from the document, and undo and redo stay per user", async ({
  page,
  request,
  browser,
}) => {
  await signIn(page, request, `e2e-nodes-${Date.now()}@example.com`);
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

  await seedFrames(page, [
    { id: "frame0000001", name: "Home", x: 0, y: 0 },
    { id: "frame0000002", name: "Cart", x: 460, y: 0 },
  ]);
  const frames = page.locator("[data-node-type=frame]");
  await expect(frames).toHaveCount(2);
  await expect(page.locator("[data-node-id=frame0000001]")).toContainText("Home");

  // A second tab of the same user sees the nodes and edits one of them.
  const second = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const peer = await second.newPage();
    await peer.goto(page.url());
    await expect(peer.locator("[data-node-type=frame]")).toHaveCount(2);
    await moveFrame(peer, "frame0000002", 900);
    await expect(page.locator("[data-node-id=frame0000002]")).toHaveCSS("left", "900px");

    // Undo in the first tab reverts its own move and leaves the peer's move alone.
    await page.waitForTimeout(700);
    await moveFrame(page, "frame0000001", 300);
    await expect(page.locator("[data-node-id=frame0000001]")).toHaveCSS("left", "300px");
    await page.locator(".cv").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.locator("[data-node-id=frame0000001]")).toHaveCSS("left", "0px");
    await expect(page.locator("[data-node-id=frame0000002]")).toHaveCSS("left", "900px");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(page.locator("[data-node-id=frame0000001]")).toHaveCSS("left", "300px");
    await expect(page.locator("[data-node-id=frame0000002]")).toHaveCSS("left", "900px");
  } finally {
    await second.close();
  }
});
