import { expect, type Locator, type Page } from "@playwright/test";
import { addFrame, editorOptions, test } from "./helpers/editor";
import { magicLinkFor } from "./helpers/mail";

test.use(editorOptions);

async function signIn(page: Page, request: Parameters<typeof magicLinkFor>[0], email: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
}

/** The row button of a board in the boards list of an editor page. */
const boardRow = (editor: Locator, name: string) =>
  editor.getByRole("group", { name: "Boards" }).getByRole("button", { name, exact: true });

test("reload and closing Present both return to the second board", async ({ page, newProject }) => {
  test.setTimeout(120_000);
  await newProject("Board navigation");
  const editor = page.getByRole("region", { name: "Project editor" });
  const saved = editor.getByRole("status").filter({ hasText: "Saved" });
  const second = boardRow(editor, "Board 2");
  await expect(page).toHaveURL((current) => current.searchParams.has("board"));
  const firstUrl = page.url();
  await editor.getByRole("button", { name: "New board" }).click();
  await boardRow(editor, "Board 1").click();
  await expect(page).toHaveURL(firstUrl);
  await second.click();
  await expect(second).toHaveAttribute("aria-current", "true");
  await expect(page).not.toHaveURL(firstUrl);
  await expect(saved).toBeVisible();
  const url = new URL(page.url());
  const boardId = url.searchParams.get("board");
  if (!boardId) throw new Error("Missing board in editor URL");
  await page.reload();
  await expect(second).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(url.href);

  const frame = await addFrame(page, "<h1>Second board</h1>");
  await expect(frame.getByText("Second board")).toBeVisible({ timeout: 30_000 });
  await expect(saved).toBeVisible();
  const [viewer] = await Promise.all([
    page.context().waitForEvent("page"),
    editor.getByRole("button", { name: "Present", exact: true }).first().click(),
  ]);
  await expect(viewer).toHaveURL(
    (current) => current.pathname === `${url.pathname}/proto/${boardId}`,
  );
  await expect(viewer.frameLocator("[data-current] iframe").getByText("Second board")).toBeVisible({
    timeout: 30_000,
  });
  await viewer.getByRole("button", { name: "Close", exact: true }).click();
  await expect(viewer).toHaveURL(url.href);
  await expect(
    boardRow(viewer.getByRole("region", { name: "Project editor" }), "Board 2"),
  ).toHaveAttribute("aria-current", "true");
  await viewer.close();
});

test("renaming the first board persists across reload and reaches a second tab live", async ({
  page,
  request,
  browser,
}) => {
  await signIn(page, request, `e2e-editor-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${Date.now()}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/studio-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Checkout");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Checkout" }).click();

  const editor = page.getByRole("region", { name: "Project editor" });
  await expect(boardRow(editor, "Board 1")).toBeVisible();
  await expect(editor.getByRole("status")).toHaveText("Saved");

  // A second browser context signed in as the same user watches the same document.
  const second = await browser.newContext({ storageState: await page.context().storageState() });
  const peer = await second.newPage();
  await peer.goto(page.url());
  const peerEditor = peer.getByRole("region", { name: "Project editor" });
  await expect(boardRow(peerEditor, "Board 1")).toBeVisible();

  await boardRow(editor, "Board 1").dblclick();
  await editor.getByRole("textbox", { name: "Board name" }).fill("Home");
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("status")).toHaveText("Saved");
  await expect(boardRow(peerEditor, "Home")).toBeVisible();

  await page.reload();
  await expect(
    boardRow(page.getByRole("region", { name: "Project editor" }), "Home"),
  ).toBeVisible();
  await second.close();
});
