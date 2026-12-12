import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";
import {
  addFrame,
  closeDrawer,
  editElement,
  editorOptions,
  openTokens,
  test,
} from "./helpers/editor";

test.use(editorOptions);

async function commit(page: Page, drawer: Locator, name: string, value: string) {
  const field = drawer.getByLabel(name, { exact: true });
  await field.fill(value);
  // Names re-key their input on commit, so press on the page, not on the (renamed) locator.
  await page.keyboard.press("Enter");
}

/** The menu is re-rendered by live document updates, so reopen it until the item is clickable. */
async function createColor(page: Page, drawer: Locator) {
  await expect(async () => {
    await drawer.getByRole("button", { name: "Create variable" }).click();
    await page.getByRole("menuitem", { name: "Color" }).click({ timeout: 3000 });
  }).toPass({ timeout: 20_000 });
}

async function transfer(page: Page, name: string) {
  await page.getByRole("button", { name: "Import / export" }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

const primary = "color/brand/primary";
const alias = "color/brand/accent";

test("theme variables, live frame modes, styles and DTCG round trip", async ({
  page,
  newProject,
}) => {
  test.setTimeout(180_000);
  await newProject("Tokens");
  const content = await addFrame(page, '<h1 data-vid="hd1a2b3c">Brand</h1>');
  const heading = content.getByRole("heading", { name: "Brand" });
  const frames = page.locator("[data-node-type=frame]");

  await test.step("build a two-mode collection and an alias", async () => {
    const drawer = await openTokens(page);
    await drawer.getByRole("button", { name: "New collection" }).click();
    await commit(page, drawer, "Name of the new collection", "theme");
    await commit(page, drawer, "Rename mode Mode 1", "light");
    await drawer.getByRole("button", { name: "Add mode" }).click();
    await commit(page, drawer, "Rename mode Mode 2", "dark");
    await createColor(page, drawer);
    await expect(drawer.getByLabel("Name of new-variable", { exact: true })).toBeFocused();
    await commit(page, drawer, "Name of new-variable", primary);
    await commit(page, drawer, `${primary}, light`, "#123456");
    await commit(page, drawer, `${primary}, dark`, "#654321");
    await createColor(page, drawer);
    await expect(
      drawer.getByLabel("Name of color/brand/new-variable", { exact: true }),
    ).toBeFocused();
    await commit(page, drawer, "Name of color/brand/new-variable", "accent");
    await drawer
      .getByRole("button", { name: `Alias ${alias} (light) to another variable` })
      .click();
    await page
      .getByRole("list", { name: "Variables", exact: true })
      .getByRole("button", { name: /color\/brand\/primary/ })
      .click();
    await expect(drawer.getByLabel(`${alias}, light, alias`)).toHaveText(primary);
    await closeDrawer(drawer);
  });

  await test.step("bind the fill and hot swap the token sheet without reloading", async () => {
    await editElement(page, heading);
    await page.getByRole("button", { name: "Bind fill to a variable" }).click();
    await page.getByRole("button", { name: /color\/brand\/primary/ }).click();
    await expect
      .poll(async () =>
        (await content.locator('style[data-virta-sheet="managed"]').textContent())
          ?.replace(/\s+/g, " ")
          .includes(".virta-hd1a2b3c { background-color: var(--color-brand-primary);"),
      )
      .toBe(true);
    await expect(heading).toHaveCSS("background-color", "rgb(18, 52, 86)");
    const iframe = frames.locator("iframe");
    // A replacement iframe loses the counter, a navigation increments it.
    await iframe.evaluate(
      (node: {
        dataset: { loads?: string };
        addEventListener(event: "load", handler: () => void): void;
      }) => {
        let loads = 0;
        node.dataset.loads = "0";
        node.addEventListener("load", () => {
          node.dataset.loads = String(++loads);
        });
      },
    );
    const drawer = await openTokens(page);
    await commit(page, drawer, `${primary}, light`, "#336699");
    await expect(heading).toHaveCSS("background-color", "rgb(51, 102, 153)");
    await drawer.getByRole("radio", { name: "Text styles" }).click();
    await drawer.getByRole("button", { name: "New text style" }).click();
    await commit(page, drawer, "Font size, new-text-style", "28");
    await drawer.getByRole("radio", { name: "Grid styles" }).click();
    await drawer.getByRole("button", { name: "New grid style" }).click();
    await closeDrawer(drawer);
    await expect(iframe).toHaveAttribute("data-loads", "0");
    await page
      .getByRole("combobox", { name: "Text style", exact: true })
      .selectOption({ label: "new-text-style · 28/24" });
    await expect(heading).toHaveCSS("font-size", "28px");
  });

  await test.step("force dark and show a grid on a second frame of the same page", async () => {
    await page.getByText(/^Editing /).click();
    await page.keyboard.press("Escape");
    await expect(page.getByText(/^Editing /)).toHaveCount(0);
    await page
      .getByRole("button", { name: "Screen: Brand", exact: true })
      .dragTo(page.locator(".cv"), { targetPosition: { x: 360, y: 380 } });
    await expect(frames).toHaveCount(2);
    const second = frames.nth(1);
    const other = second.locator("iframe").contentFrame().getByRole("heading", { name: "Brand" });
    await expect(other).toHaveCSS("background-color", "rgb(51, 102, 153)");
    // Dropping the page selects its new frame.
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await page.getByRole("radio", { name: "dark", exact: true }).click();
    await expect(other).toHaveCSS("background-color", "rgb(101, 67, 33)");
    await expect(heading).toHaveCSS("background-color", "rgb(51, 102, 153)");
    await page.getByRole("switch", { name: "Show layout grid" }).check({ force: true });
    await expect(second.getByTestId("grid-overlay")).toBeVisible();
  });

  await test.step("import the downloaded DTCG into an empty project", async () => {
    await openTokens(page);
    const pending = page.waitForEvent("download");
    await transfer(page, "Export DTCG JSON");
    const file = await pending;
    await newProject("Roundtrip");
    const drawer = await openTokens(page);
    await transfer(page, "Import DTCG JSON…");
    await page.getByLabel("JSON file", { exact: true }).setInputFiles({
      name: file.suggestedFilename(),
      mimeType: "application/json",
      buffer: await readFile(await file.path()),
    });
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await expect(drawer.getByLabel(`${primary}, light`, { exact: true })).toHaveValue("#336699");
    await expect(drawer.getByLabel(`${primary}, dark`, { exact: true })).toHaveValue("#654321");
    await expect(drawer.getByLabel(`${alias}, light, alias`)).toHaveText(primary);
  });
});

test("import local Figma variables with collections and modes", async ({ page, newProject }) => {
  test.setTimeout(90_000);
  await newProject("Figma");
  const drawer = await openTokens(page);
  await transfer(page, "Import from Figma…");
  await page
    .locator('input[aria-label="JSON file"]')
    .setInputFiles("packages/tokens/src/figma/fixtures/variables-local.json");
  await expect(page.getByText("Collections 2 · Modes 3 · Variables 6")).toBeVisible();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await drawer.getByRole("button", { name: /^Primitives 2$/ }).click();
  await expect(drawer.getByLabel("space/4, Value", { exact: true })).toHaveValue("16");
});
