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

/** Selects the frame (the selection layer above the nodes takes the pointer) and opens Code. */
async function openCode(page: Page) {
  const frame = page.locator("[data-node-id=frame0000001]");
  await expect(frame).toBeVisible();
  const box = await frame.boundingBox();
  if (!box) throw new Error("The frame is not on screen");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  const editor = page.getByTestId("code-editor");
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30_000 });
  return editor;
}

/** Puts the keyboard focus in Monaco and waits until it has it, so typed keys are not lost. */
async function focusEditor(editor: ReturnType<Page["getByTestId"]>) {
  await expect(async () => {
    await editor.click();
    await expect(editor.locator(".monaco-editor")).toHaveClass(/\bfocused\b/, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

/** The text Monaco shows (visible lines; Monaco renders spaces as no-break spaces). */
async function shownCode(page: Page): Promise<string> {
  return (await page.getByTestId("code-editor").locator(".view-lines").innerText()).replace(
    /\u00a0/g,
    " ",
  );
}

test("the code editor edits page HTML through Yjs, adds vids, persists and formats", async ({
  page,
  request,
  browser,
}) => {
  test.setTimeout(150_000);
  const run = Date.now();
  const holderName = `e2e-code-a-${run}`;
  const otherEmail = `e2e-code-b-${run}@example.com`;
  await signIn(page, request, `${holderName}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Code ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/code-/);

  await page.getByRole("button", { name: "Members" }).click();
  const members = page.getByRole("dialog", { name: "Workspace members" });
  await members.getByRole("textbox", { name: "Email address to invite" }).fill(otherEmail);
  await members.getByRole("combobox", { name: "Role for the new member" }).selectOption("editor");
  await members.getByRole("button", { name: "Send invite" }).click();
  await expect(members.getByRole("combobox", { name: /^Role of e2e-code-b/ })).toHaveValue(
    "editor",
  );
  await members.getByRole("button", { name: "Close" }).click();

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
    const ops = await import("/src/doc/node-ops.ts");
    const project = window.__virtaDev.project;
    const boardId = Object.keys(project.doc.getMap("boards").toJSON())[0];
    const [pageId] = Object.entries(project.doc.getMap("pages").toJSON())[0];
    ops.createNode(project, boardId, {
      id: "frame0000001", type: "frame", name: "Pricing", x: 0, y: 0, w: 480, h: 320,
      rotation: 0, locked: false, pageId, snapshotId: null,
      viewport: { width: 480, height: 320 }, clip: true,
    });
  })()`);

  const editor = await openCode(page);
  await test.step("typing in the HTML tab writes the page source; vids follow a pause", async () => {
    await focusEditor(editor);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type('<main   class="hero"><h1>Hello</h1></main>');
    await expect
      .poll(() => shownCode(page), { timeout: 15_000 })
      .toMatch(
        /^<main data-vid="[0-9a-z]{8}" {3}class="hero"><h1 data-vid="[0-9a-z]{8}">Hello<\/h1><\/main>$/,
      );
    await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  });

  const otherContext = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });
  try {
    await test.step("another member sees the code read-only, with the holder's cursor", async () => {
      const other = await otherContext.newPage();
      await other.goto(await magicLinkFor(other.request, otherEmail));
      await other.goto(page.url());
      await openCode(other);
      await expect.poll(() => shownCode(other), { timeout: 15_000 }).toContain("Hello");
      // Move the holder's cursor so its position is shared.
      await focusEditor(editor);
      await page.keyboard.press("End");
      await expect(other.locator(".cv-rlabel")).toHaveText(holderName, { timeout: 15_000 });
      await expect(other.getByText("Read only", { exact: true })).toBeVisible();
      await other.getByTestId("code-editor").click();
      await other.keyboard.type("intruder");
      await expect.poll(() => shownCode(other)).not.toContain("intruder");
    });
  } finally {
    await otherContext.close();
  }

  await test.step("the source is persisted: a reload shows it", async () => {
    await page.reload();
    await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await openCode(page);
    await expect.poll(() => shownCode(page), { timeout: 15_000 }).toContain("<h1 data-vid=");
  });

  await test.step("Format document runs Prettier and keeps the vids", async () => {
    await expect.poll(() => shownCode(page), { timeout: 15_000 }).toMatch(/<\/main>$/);
    const before = await shownCode(page);
    const vids = [...before.matchAll(/data-vid="([0-9a-z]{8})"/g)].map((match) => match[1]);
    await page.getByRole("button", { name: "Format document" }).click();
    await expect
      .poll(() => shownCode(page), { timeout: 15_000 })
      .toMatch(/<main data-vid="[0-9a-z]{8}" class="hero">/);
    const after = await shownCode(page);
    expect([...after.matchAll(/data-vid="([0-9a-z]{8})"/g)].map((match) => match[1])).toEqual(vids);
  });
});
