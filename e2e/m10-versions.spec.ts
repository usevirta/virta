import { expect, test, type Locator, type Page } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({
  locale: "en-US",
  viewport: { width: 1920, height: 1080 },
  actionTimeout: 15000,
});

const original = `<main data-vid="main0001" style="padding:80px;min-height:600px"><h1 data-vid="head0001">Original heading</h1></main>`;
const changed = original.replace("Original heading", "Changed heading");

async function writeHtml(page: Page, value: string, existing?: string) {
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  await page.getByRole("tab", { name: "HTML", exact: true }).click();
  const editor = page.getByTestId("code-editor");
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30000 });
  // The editor stays read-only until this client holds the page lock.
  await expect(editor.getByRole("textbox")).not.toHaveAttribute("aria-readonly", "true");
  if (existing) await expect(editor.locator(".view-lines")).toContainText(existing);
  await editor.click();
  await page.keyboard.press("Control+a");
  // Pasted, not typed: typing makes Monaco auto-close brackets.
  await page.evaluate(`(() => {
    const target = document.activeElement;
    if (!target) throw new Error("The code editor has no focus");
    const data = new DataTransfer();
    data.setData("text/plain", ${JSON.stringify(value)});
    target.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  })()`);
}

async function center(locator: Locator, vertical = 0.5) {
  await expect(locator).toBeVisible({ timeout: 15000 });
  const box = await locator.boundingBox();
  if (!box) throw new Error("Missing canvas geometry");
  return { x: box.x + box.width / 2, y: box.y + box.height * vertical };
}

async function openHistory(page: Page) {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  const drawer = page.getByRole("dialog", { name: "Version history" });
  await expect(drawer).toBeVisible();
  return drawer;
}

test("versions: save, preview, restore with a safety copy, convergence and an automatic version", async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(240000);
  const run = Date.now();
  const email = `e2e-versions-${run}@example.com`;
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill("Versions " + run);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/versions-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("History");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "History" }).click();
  const shell = page.getByRole("region", { name: "Project editor" });
  const saved = shell.getByRole("status").filter({ hasText: "Saved" });
  await expect(saved).toBeVisible();
  const editorUrl = page.url();
  const frames = page.locator(".cv [data-node-type=frame]");
  const heading = (client: Page, name: string) =>
    client
      .locator(".cv [data-node-type=frame] iframe")
      .first()
      .contentFrame()
      .getByRole("heading", {
        name,
      });

  await test.step("Build a page and save a named version", async () => {
    await shell.getByRole("button", { name: "New page", exact: true }).click();
    const name = shell.getByRole("textbox", { name: "Page name" });
    await name.fill("Landing");
    await name.press("Enter");
    await shell
      .getByRole("button", { name: "Screen: Landing", exact: true })
      .dragTo(shell.locator(".cv"), { targetPosition: { x: 80, y: 100 } });
    await expect(frames).toHaveCount(1);
    await shell.getByRole("button", { name: "Zoom to fit" }).click();
    const point = await center(frames.first(), 0.82);
    await page.mouse.click(point.x, point.y);
    await writeHtml(page, original);
    await expect(heading(page, "Original heading")).toBeVisible();
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await expect(saved).toBeVisible();

    const drawer = await openHistory(page);
    await drawer.getByRole("button", { name: "Name this version" }).click();
    const dialog = page.getByRole("dialog", { name: "Save version" });
    await dialog.getByRole("textbox", { name: "Version name" }).fill("Baseline");
    await dialog.getByRole("textbox", { name: "Description (optional)" }).fill("Before the rework");
    await dialog.getByRole("button", { name: "Save version" }).click();
    await expect(drawer.getByText("Baseline", { exact: true })).toBeVisible();
    await expect(drawer.getByText("Before the rework")).toBeVisible();
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    await expect(drawer).toBeHidden();
  });

  await test.step("Change the page and the board", async () => {
    await writeHtml(page, changed, "Original heading");
    await expect(heading(page, "Changed heading")).toBeVisible();
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await expect(saved).toBeVisible();
    await page.mouse.click(10, 500);
    await page.keyboard.press("Escape");
    const again = await center(frames.first(), 0.82);
    await page.mouse.click(again.x, again.y, { button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate page", exact: true }).click();
    await expect(frames).toHaveCount(2);
    await expect(saved).toBeVisible();
  });

  const second = await context.newPage();
  await second.goto(editorUrl);
  const secondShell = second.getByRole("region", { name: "Project editor" });
  await expect(secondShell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(second.locator(".cv [data-node-type=frame]")).toHaveCount(2);
  await expect(heading(second, "Changed heading")).toBeVisible();

  await test.step("Preview the named version without touching the live project", async () => {
    const drawer = await openHistory(page);
    const row = drawer.locator(".version-row").filter({ hasText: "Baseline" });
    await row.getByRole("button", { name: "Preview" }).click();
    await expect(drawer.getByText("Previewing Baseline, read-only")).toBeVisible();
    const preview = drawer.locator(".version-board");
    await expect(preview.locator("[data-node-type=frame]")).toHaveCount(1);
    // Frames render live only at a readable zoom, so show the board at full size.
    await drawer.getByRole("button", { name: "100%" }).click();
    // The preview is inert, so it is out of the accessibility tree: match the element itself.
    await expect(preview.locator("iframe").first().contentFrame().locator("h1")).toHaveText(
      "Original heading",
      { timeout: 30000 },
    );
    await expect(drawer.getByText("Differences from current")).toBeVisible();
    await expect(frames).toHaveCount(2);
    await expect(heading(page, "Changed heading")).toBeVisible();
    await drawer.getByRole("button", { name: "Exit preview" }).click();
    await expect(drawer.getByText("Previewing Baseline, read-only")).toBeHidden();
  });

  await test.step("Restore it and check both clients", async () => {
    const drawer = page.getByRole("dialog", { name: "Version history" });
    const row = drawer.locator(".version-row").filter({ hasText: "Baseline" });
    await row.getByRole("button", { name: "Restore", exact: true }).click();
    const confirm = page.getByRole("dialog", { name: "Restore" });
    await expect(confirm).toContainText("A named copy of the current project is saved first.");
    await confirm.getByRole("button", { name: "Restore", exact: true }).click();
    await expect(page.getByText("Restored Baseline")).toBeVisible({ timeout: 30000 });
    await expect(
      drawer.locator(".version-row").filter({ hasText: "Before restore" }),
    ).toBeVisible();
    await drawer.getByRole("button", { name: "Close", exact: true }).click();
    for (const client of [page, second]) {
      await expect(client.locator(".cv [data-node-type=frame]")).toHaveCount(1);
      await expect(heading(client, "Original heading")).toBeVisible({ timeout: 30000 });
    }
  });

  await test.step("Closing the last session creates an automatic version", async () => {
    await second.close();
    await page.close();
    const project = /\/p\/([0-9a-f-]{36})/.exec(editorUrl)?.[1];
    expect(project).toBeTruthy();
    await expect
      .poll(
        async () => {
          const response = await context.request.get(
            `http://localhost:${process.env["API_PORT"] ?? "3101"}/projects/${project}/versions?limit=50`,
          );
          const body = (await response.json()) as { items?: { kind: string }[] };
          return body.items?.some((v) => v.kind === "auto");
        },
        { timeout: 60000 },
      )
      .toBe(true);
  });
});
