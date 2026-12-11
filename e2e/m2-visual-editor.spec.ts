import { expect, test, type Page } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });

const API_URL = `http://localhost:${process.env["API_PORT"] ?? "3101"}`;
const COLLAB_URL = `ws://localhost:${process.env["COLLAB_PORT"] ?? "3102"}`;

const HTML =
  '<main data-vid="mn1a2b3c"><h1 data-vid="hd1a2b3c">Pricing</h1>' +
  '<section data-vid="sc1a2b3c"><p data-vid="pa1a2b3c">Starter</p>' +
  '<p data-vid="pb1a2b3c">Pro</p></section></main>';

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

/**
 * Opens the page source in the page with the app's own collab client, outside React, so the
 * test reads html and managedCss as the server has them.
 */
async function openSource(page: Page, rootDocId: string, sourceDocId: string): Promise<void> {
  await page.evaluate(`(async () => {
    const { createCollabConnection } = await import("/src/collab/provider.ts");
    const connection = createCollabConnection(${JSON.stringify(COLLAB_URL)}, ${JSON.stringify(rootDocId)});
    const source = connection.openSubdoc(${JSON.stringify(sourceDocId)});
    window.__visualTest = { connection, source };
    await new Promise((resolve) => {
      const check = () => (source.getSnapshot().status === "synced" ? resolve() : setTimeout(check, 20));
      check();
    });
  })()`);
}

const readField = (page: Page, field: "html" | "managedCss" | "js") =>
  page.evaluate<string>(
    `window.__visualTest.source.doc.getText(${JSON.stringify(field)}).toJSON()`,
  );

const vidsOf = (html: string) => [...html.matchAll(/data-vid="([0-9a-z]{8})"/g)].map((m) => m[1]);

test("the visual editor writes html and managed css, and Inspect reads them back", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const run = Date.now();
  await signIn(page, request, `e2e-visual-${run}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Visual ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/visual-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Storefront");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Storefront" }).click();
  const shell = page.getByRole("region", { name: "Project editor" });
  await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const projectId = /\/p\/([^/?#]+)/.exec(page.url())?.[1] ?? "";

  await shell.getByRole("button", { name: "New page", exact: true }).click();
  const name = shell.getByRole("textbox", { name: "Page name" });
  await name.fill("Pricing");
  await name.press("Enter");
  const pageRow = shell.getByRole("button", { name: "Screen: Pricing", exact: true });
  await pageRow.dragTo(shell.locator(".cv"), { targetPosition: { x: 120, y: 120 } });
  const frame = page.locator("[data-node-type=frame]");
  await expect(frame.getByText("Desktop 1440")).toBeVisible();
  const content = page.frameLocator("[data-node-type=frame] iframe");

  const sourceDocId = await page.evaluate<string>(`(() => {
    const pages = window.__virtaDev.project.doc.getMap("pages").toJSON();
    return Object.values(pages)[0].sourceDocId;
  })()`);
  const rootDocId = await page.evaluate(
    async ({ api, id }) => {
      const response = await fetch(`${api}/projects/${id}`, { credentials: "include" });
      return ((await response.json()) as { rootDocId: string }).rootDocId;
    },
    { api: API_URL, id: projectId },
  );
  await openSource(page, rootDocId, sourceDocId);
  const html = () => readField(page, "html");
  const css = () => readField(page, "managedCss");

  /** Clicks a rendered element in the frame (page coordinates of the iframe content). */
  const elementBox = async (vid: string) => {
    const box = await content.locator(`[data-vid="${vid}"]`).boundingBox();
    if (!box) throw new Error(`Element ${vid} is not on screen`);
    return box;
  };
  const clickElement = async (vid: string) => {
    const box = await elementBox(vid);
    await page.mouse.click(box.x + 4, box.y + box.height / 2);
  };
  /** Back to board mode with the frame selected (the selection layer takes the pointer). */
  const selectFrame = async () => {
    await page.getByText(/^Editing /).click();
    await page.keyboard.press("Escape");
    await expect(page.getByText(/^Editing /)).toHaveCount(0);
    const box = await frame.getByText("Pricing", { exact: true }).boundingBox();
    if (!box) throw new Error("The frame label is not on screen");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await expect(page.getByLabel("Viewport")).toBeVisible();
  };
  const design = page.getByRole("complementary", { name: "Inspector" });
  const commit = async (label: string, value: string) => {
    const field = design.getByRole("textbox", { name: label, exact: true });
    await field.fill(value);
    await field.press("Enter");
  };

  await test.step("seed the page from the code editor", async () => {
    const box = await frame.boundingBox();
    if (!box) throw new Error("The frame is not on screen");
    await page.mouse.click(box.x + box.width / 2, box.y + 40);
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    await writeTab(page, "HTML", HTML);
    await expect(content.getByRole("heading", { name: "Pricing" })).toBeVisible({
      timeout: 15_000,
    });
    await expect.poll(html, { timeout: 15_000 }).toBe(HTML);
  });

  await test.step("1 · select an element in edit mode and change its text", async () => {
    const box = await elementBox("hd1a2b3c");
    await page.mouse.dblclick(box.x + 4, box.y + box.height / 2);
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    const text = design.getByRole("textbox", { name: "Text", exact: true });
    await expect(text).toHaveValue("Pricing");
    await text.fill("Plans & pricing");
    await text.press("ControlOrMeta+Enter");
    await expect.poll(html).toContain('<h1 data-vid="hd1a2b3c">Plans &amp; pricing</h1>');
    await expect(content.getByRole("heading", { name: "Plans & pricing" })).toBeVisible();
  });

  await test.step("2 · auto layout, gap, padding, background and radius", async () => {
    await clickElement("sc1a2b3c");
    await expect(design.getByTestId("design-layout")).toBeVisible();
    await design.getByRole("radio", { name: "Auto layout (flex)" }).click();
    await expect(design.getByRole("radio", { name: "Horizontal" })).toBeChecked();
    await commit("Gap", "24");
    await design.getByRole("button", { name: "Padding, same on all sides" }).click();
    await commit("Padding", "16");
    await commit("Fill", "#f5f5f5");
    await commit("Corner radius", "12");
  });

  await test.step("3 · managed css holds .virta-<vid> rules and the element has the class", async () => {
    await expect
      .poll(css)
      .toBe(
        ".virta-sc1a2b3c {\n  display: flex;\n  flex-direction: row;\n  gap: 24px;\n" +
          "  padding: 16px;\n  background-color: #f5f5f5;\n  border-radius: 12px;\n}\n",
      );
    expect(await html()).toContain('<section data-vid="sc1a2b3c" class="virta-sc1a2b3c">');
    const section = content.locator('[data-vid="sc1a2b3c"]');
    await expect(section).toHaveCSS("display", "flex");
    await expect(section).toHaveCSS("column-gap", "24px");
    await expect(section).toHaveCSS("padding-top", "16px");
    await expect(section).toHaveCSS("background-color", "rgb(245, 245, 245)");
    await expect(section).toHaveCSS("border-top-left-radius", "12px");
  });

  await test.step("4 · a non-default breakpoint writes into its @media block", async () => {
    await selectFrame();
    await page.getByLabel("Viewport").selectOption("mobile");
    await expect(frame.getByText("Mobile 390")).toBeVisible();
    const box = await elementBox("sc1a2b3c");
    await page.mouse.dblclick(box.x + 4, box.y + 4);
    await expect(design.getByText("Styles apply to Mobile")).toBeVisible();
    await design.getByRole("button", { name: "Padding, same on all sides" }).click();
    await commit("Padding", "8");
    await expect
      .poll(css)
      .toContain("@media (max-width: 390px) {\n  .virta-sc1a2b3c {\n    padding: 8px;\n  }\n}");
    expect(await css()).toContain("  padding: 16px;\n");
    await expect(content.locator('[data-vid="sc1a2b3c"]')).toHaveCSS("padding-top", "8px");
  });

  await test.step("5 · insert, duplicate, wrap and reorder by drag", async () => {
    await clickElement("pb1a2b3c");
    await expect(design.getByTestId("design-structure")).toBeVisible();
    await design.getByRole("button", { name: "Insert" }).click();
    await page.getByRole("menuitem", { name: "Button" }).click();
    await expect
      .poll(html)
      .toMatch(/Pro<\/p><button data-vid="[0-9a-z]{8}" type="button">Button<\/button><\/section>/);

    // The frame reloads the html after a pause: act on what it renders.
    await expect(content.locator("section > button")).toBeVisible();
    await clickElement("pa1a2b3c");
    await design.getByRole("button", { name: "Duplicate" }).click();
    await expect.poll(async () => (await html()).match(/>Starter<\/p>/g)?.length).toBe(2);
    const copy = vidsOf(await html()).find(
      (vid) => !["mn1a2b3c", "hd1a2b3c", "sc1a2b3c", "pa1a2b3c", "pb1a2b3c"].includes(vid ?? ""),
    );
    expect(copy).toBeDefined();

    await design.getByRole("button", { name: "Wrap in container" }).click();
    await expect
      .poll(html)
      .toMatch(/<div data-vid="[0-9a-z]{8}"><p data-vid="[0-9a-z]{8}">Starter<\/p><\/div>/);

    await expect(content.locator("section > div > p")).toHaveCount(1);
    // Drag "Pro" after the button: the handle sits in the tag of the selected element.
    await clickElement("pb1a2b3c");
    const handle = page.getByRole("button", { name: "Drag to reorder among siblings" });
    await expect(handle).toBeVisible();
    // The outline follows the selection once the runtime measured it: wait for it over "Pro".
    const pro = await elementBox("pb1a2b3c");
    await expect
      .poll(async () => Math.abs(((await handle.boundingBox())?.x ?? 0) - pro.x) < pro.width + 20)
      .toBe(true);
    const from = await handle.boundingBox();
    const last = await content.locator("section > button").boundingBox();
    if (!from || !last) throw new Error("The drag handle or the button is not on screen");
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(last.x + last.width - 2, last.y + last.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(html).toMatch(/Button<\/button><p data-vid="pb1a2b3c">Pro<\/p><\/section>/);
  });

  await test.step("6 · Inspect shows the vid and flags literal values", async () => {
    // Back on Desktop, where the base rule holds every literal written in step 2.
    await selectFrame();
    await page.getByLabel("Viewport").selectOption("desktop");
    await expect(frame.getByText("Desktop 1440")).toBeVisible();
    const box = await elementBox("sc1a2b3c");
    await page.mouse.dblclick(box.x + 4, box.y + 4);
    await page.getByRole("tab", { name: "Inspect", exact: true }).click();
    await expect(page.getByTestId("inspect-vid")).toHaveText("sc1a2b3c");
    // Every literal of the base rule is flagged: a length, the spacing, a color and a radius.
    await expect(page.getByTestId("inspect-unbound")).toHaveText(
      "4 values not bound to tokens. Bind gap, padding, background-color, border-radius so theme " +
        "and mode changes reach this element.",
    );
  });

  await test.step("7 · an email page warns about JavaScript", async () => {
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    await writeTab(page, "JS", "document.title = 'Pricing';");
    await expect.poll(() => readField(page, "js")).toContain("document.title");
    await selectFrame();
    await page.getByRole("combobox", { name: "Type" }).selectOption("email");
    await expect(page.getByText(/^\d+ email client warnings?$/)).toBeVisible();
    await expect(page.getByText(/JavaScript/).first()).toBeVisible();
  });

  await test.step("8 · a reformatted html without vids keeps the vids", async () => {
    const before = await html();
    const reformatted = before.replace(/ data-vid="[0-9a-z]{8}"/g, "").replace(/></g, ">\n<");
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    await writeTab(page, "HTML", reformatted);
    await expect.poll(async () => (await html()).includes("\n"), { timeout: 15_000 }).toBe(true);
    await expect
      .poll(async () => vidsOf(await html()), { timeout: 15_000 })
      .toEqual(vidsOf(before));
    expect(await css()).toContain(".virta-sc1a2b3c {");
  });
});
