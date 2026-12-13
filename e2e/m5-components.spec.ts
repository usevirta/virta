import { expect, type Locator, type Page } from "@playwright/test";
import { editorOptions, test } from "./helpers/editor";

test.use(editorOptions);

/** Replaces the text of the Monaco editor in `scope`; pasted, since typing makes Monaco close brackets. */
async function paste(page: Page, scope: Locator | Page, value: string) {
  const editor = scope.getByTestId("code-editor");
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30000 });
  // The editor stays read-only until this client holds the lock; edits made before are lost.
  await expect(editor.getByRole("textbox")).not.toHaveAttribute("aria-readonly", "true");
  await editor.click();
  await page.keyboard.press("Control+a");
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

const HOME = `<main data-vid="main0001" style="padding:40px;min-height:700px"><h1 data-vid="head0001">Shop</h1></main>`;

/** Creates a page, puts it on the board as a frame and seeds its HTML. */
async function seedFrame(page: Page, html: string) {
  const shell = page.getByRole("region", { name: "Project editor" });
  await shell.getByRole("button", { name: "New page", exact: true }).click();
  const name = shell.getByRole("textbox", { name: "Page name" });
  await name.fill("Shop");
  await name.press("Enter");
  await shell
    .getByRole("button", { name: "Screen: Shop", exact: true })
    .dragTo(shell.locator(".cv"), { targetPosition: { x: 80, y: 100 } });
  const frame = page.locator("[data-node-type=frame]");
  await expect(frame).toHaveCount(1);
  await shell.getByRole("button", { name: "Zoom to fit" }).click();
  const box = await frame.boundingBox();
  if (!box) throw new Error("Missing frame geometry");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.82);
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  await page.getByRole("tab", { name: "HTML", exact: true }).click();
  await paste(page, page.getByRole("complementary", { name: "Inspector" }), html);
  const content = frame.locator("iframe").contentFrame();
  await expect(content.locator("main")).toBeVisible();
  await page.getByRole("tab", { name: "Design", exact: true }).click();
  return { frame, content };
}

test("project component: variant axis, slot, instance overrides and edit from instance", async ({
  page,
  newProject,
}) => {
  test.setTimeout(240000);
  await newProject("Components");
  const { content } = await seedFrame(page, HOME);
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const sidebar = page.getByRole("tab", { name: "Components", exact: true });

  await test.step("Create the app-button component with a variant axis and a slot", async () => {
    await sidebar.click();
    await page.getByRole("button", { name: "New component" }).click();
    const tag = page.getByRole("textbox", { name: "Tag", exact: true });
    // The field follows the editing lock, which can be re-taken once while the editor opens.
    await expect(async () => {
      await expect(tag).toBeEnabled({ timeout: 5000 });
      await tag.fill("app-button", { timeout: 3000 });
    }).toPass({ timeout: 40000 });
    await tag.press("Enter");
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Button");
    await name.press("Enter");
    await expect(page.getByText("<app-button>", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Axis", exact: true }).click();
    const axisName = page.getByRole("textbox", { name: "Axis name" });
    await axisName.fill("kind");
    await axisName.press("Enter");
    const axis = page.getByRole("group", { name: "Axis kind" });
    const newValue = axis.getByRole("textbox", { name: "Add a value to kind" });
    await newValue.fill("primary");
    await newValue.press("Enter");
    await newValue.fill("ghost");
    await newValue.press("Enter");
    await axis.getByRole("button", { name: "Remove a", exact: true }).click();
    await axis.getByRole("button", { name: "Remove b", exact: true }).click();
    await expect(axis.getByText("primary")).toBeVisible();
    const slot = page.getByRole("textbox", { name: "Default content of (default slot)" });
    await slot.fill("Button");
    await slot.press("Enter");
    await page.getByRole("tab", { name: "Template", exact: true }).click();
    await paste(page, page, '<button class="btn"><slot></slot></button>');
    await page.getByRole("tab", { name: "CSS", exact: true }).click();
    await paste(
      page,
      page,
      ".btn{background:rgb(0,0,255);color:#fff;padding:8px 16px;border:0}\napp-button[kind=ghost] .btn{background:rgb(255,255,255);color:#000;border:1px solid #000}",
    );
    await page.getByRole("button", { name: "Back to board" }).click();
  });

  await test.step("Insert an instance, switch its variant and fill its slot", async () => {
    // The pointer goes to the empty area of the main element: a double-click enters edit mode.
    const main = content.locator("main");
    const box = await main.boundingBox();
    if (!box) throw new Error("Missing main geometry");
    await page.mouse.dblclick(box.x + 40, box.y + box.height / 2);
    await page.getByRole("button", { name: "Insert Button" }).click();
    const instance = content.locator("app-button");
    await expect(instance).toHaveAttribute("kind", "primary");
    await expect(instance.getByRole("button", { name: "Button" })).toHaveCSS(
      "background-color",
      "rgb(0, 0, 255)",
    );
    const component = page.getByTestId("design-component");
    await component.getByRole("combobox", { name: "kind" }).selectOption("ghost");
    await expect(instance).toHaveAttribute("kind", "ghost");
    await expect(instance.getByRole("button", { name: "Button" })).toHaveCSS(
      "background-color",
      "rgb(255, 255, 255)",
    );
    const text = component.getByRole("textbox", { name: "default", exact: true });
    await text.fill("Buy now");
    await text.press("Enter");
    await expect(instance.getByRole("button", { name: "Buy now" })).toBeVisible();
    // Two more instances for the three ways of editing from an instance.
    for (const label of ["Checkout", "Details"]) {
      await page.mouse.click(box.x + 40, box.y + box.height / 2);
      await page.getByRole("button", { name: "Insert Button" }).click();
      await expect(content.locator("app-button")).toHaveCount(label === "Checkout" ? 2 : 3);
      const field = component.getByRole("textbox", { name: "default", exact: true });
      await field.fill(label);
      await field.press("Enter");
      await expect(content.getByRole("button", { name: label })).toBeVisible();
    }
    await expect(
      page
        .getByRole("listitem")
        .filter({ has: page.getByRole("button", { name: "Insert Button" }) }),
    ).toContainText("3 uses");
  });

  const dialog = page.getByRole("dialog", { name: "Edit component from instance" });
  const radius = inspector.getByRole("textbox", { name: "Corner radius", exact: true });
  /** Selects the button an instance expands to and sets its corner radius, which opens the dialog. */
  const editInside = async (label: string, value: string) => {
    const inner = content.getByRole("button", { name: label, exact: true });
    const box = await inner.boundingBox();
    if (!box) throw new Error("Missing instance geometry");
    // The first attempt can land while the previous edit still holds the lock: try again.
    await expect(async () => {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(inspector.getByText("Inside an instance of <app-button>")).toBeVisible({
        timeout: 3000,
      });
      await radius.fill(value, { timeout: 3000 });
      await radius.press("Enter");
      await expect(dialog).toBeVisible({ timeout: 4000 });
    }).toPass({ timeout: 30000 });
  };
  const corner = (label: string) => content.getByRole("button", { name: label, exact: true });

  const choose = (title: RegExp) => dialog.getByRole("radio", { name: title }).click();
  const instances = content.locator("app-button");

  await test.step("Apply edits the master for every instance", async () => {
    await editInside("Buy now", "12");
    await choose(/Apply to component/);
    await expect(dialog.getByText("Taking the lock on the master…")).toBeHidden({ timeout: 30000 });
    await dialog.getByRole("button", { name: "Apply to component", exact: true }).click();
    await expect(dialog).toBeHidden();
    for (const label of ["Buy now", "Checkout", "Details"]) {
      await expect(corner(label)).toHaveCSS("border-top-left-radius", "12px");
    }
  });

  await test.step("Create a new component for one instance only", async () => {
    await editInside("Checkout", "24");
    await choose(/Create new component/);
    const newTag = dialog.getByRole("textbox", { name: "New tag" });
    const tag = await newTag.inputValue();
    expect(tag).toMatch(/^app-button-/);
    await dialog.getByRole("button", { name: `Create ${tag}` }).click();
    await expect(dialog).toBeHidden();
    await expect(content.locator(tag)).toHaveCount(1);
    await expect(instances).toHaveCount(2);
    await expect(corner("Checkout")).toHaveCSS("border-top-left-radius", "24px");
    await expect(corner("Buy now")).toHaveCSS("border-top-left-radius", "12px");
    await expect(corner("Details")).toHaveCSS("border-top-left-radius", "12px");
  });

  await test.step("Detach an instance into plain HTML", async () => {
    await editInside("Details", "4");
    await choose(/Detach instance/);
    await dialog.getByRole("button", { name: "Detach instance", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(instances).toHaveCount(1);
    const detached = content.getByRole("button", { name: "Details", exact: true });
    await expect(detached).toBeVisible();
    await expect(instances.getByRole("button", { name: "Details" })).toHaveCount(0);
    await expect(corner("Buy now")).toHaveCSS("border-top-left-radius", "12px");
  });
});

test("global library: publish, pinned version, accept updates and copy into the project", async ({
  page,
  newProject,
}) => {
  test.setTimeout(300000);
  await newProject("Libraries");
  const { content } = await seedFrame(page, HOME);
  const manager = page.getByRole("dialog", { name: "Libraries" });
  const openManager = async () => {
    if (await manager.isVisible()) return;
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitem", { name: "Libraries" }).click();
    await expect(manager).toBeVisible();
  };

  await test.step("Create a global library with a component and publish v1", async () => {
    await openManager();
    await manager.getByRole("button", { name: "New library" }).click();
    const create = page.getByRole("dialog", { name: "New workspace library" });
    await create.getByRole("textbox", { name: "Name" }).fill("Acme UI");
    await create.getByRole("textbox", { name: "Tag prefix" }).fill("acme");
    await create.getByRole("button", { name: "Create library" }).click();
    await manager.getByRole("tab", { name: "Components" }).click();
    await manager.getByRole("button", { name: "New component" }).click();
    const tag = page.getByRole("textbox", { name: "Tag", exact: true });
    await expect(tag).toBeEnabled({ timeout: 30000 });
    await tag.fill("acme-card");
    await tag.press("Enter");
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Card");
    await name.press("Enter");
    const slot = page.getByRole("textbox", { name: "Default content of (default slot)" });
    await slot.fill("Hello");
    await slot.press("Enter");
    await page.getByRole("tab", { name: "Template", exact: true }).click();
    await paste(page, page, '<div class="card"><slot></slot></div>');
    await page.getByRole("tab", { name: "CSS", exact: true }).click();
    await paste(page, page, ".card{padding:12px;background:rgb(0,128,0);color:#fff}");
    await page.getByRole("button", { name: "Back to board" }).click();
    await openManager();
    await manager.getByRole("tab", { name: "Draft & versions" }).click();
    await manager.getByRole("button", { name: "Publish…" }).click();
    const publish = page.getByRole("dialog", { name: "Publish Acme UI" });
    await publish.getByRole("button", { name: "Publish", exact: true }).click();
    await expect(manager.getByText("v1").first()).toBeVisible();
  });

  const select = async () => {
    const box = await content.locator("main").boundingBox();
    if (!box) throw new Error("Missing main geometry");
    await page.mouse.dblclick(box.x + 40, box.y + box.height / 2);
  };
  const card = () => content.locator("acme-card .card");

  await test.step("Link the library at v1 and use its component", async () => {
    await openManager();
    await manager.getByRole("tab", { name: "Project link" }).click();
    await manager.getByRole("button", { name: "Link at v1" }).click();
    await expect(manager.getByText("Linked to ", { exact: false }).first()).toBeVisible();
    await manager.getByRole("button", { name: "Close", exact: true }).click();
    await expect(manager).toBeHidden();
    await page.getByRole("tab", { name: "Components", exact: true }).click();
    const library = page.getByRole("region", { name: "Acme UI" });
    await expect(library.getByText("Linked", { exact: true })).toBeVisible();
    await select();
    await library.getByRole("button", { name: "Insert Card" }).click();
    await expect(card()).toHaveText("Hello");
    await expect(card()).toHaveCSS("background-color", "rgb(0, 128, 0)");
  });

  await test.step("Publish v2: the project keeps v1 until it accepts the update", async () => {
    await openManager();
    await manager.getByRole("tab", { name: "Components" }).click();
    await manager.getByRole("button", { name: /^Card / }).click();
    await manager.getByRole("button", { name: "Open in component editor" }).click();
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await expect(name).toBeEnabled({ timeout: 30000 });
    await name.fill("Card Plus");
    await name.press("Enter");
    await page.getByRole("tab", { name: "CSS", exact: true }).click();
    await paste(page, page, ".card{padding:12px;background:rgb(128,0,128);color:#fff}");
    await page.getByRole("button", { name: "Back to board" }).click();
    await openManager();
    await manager.getByRole("tab", { name: "Draft & versions" }).click();
    await manager.getByRole("button", { name: "Publish…" }).click();
    await page
      .getByRole("dialog", { name: "Publish Acme UI" })
      .getByRole("button", { name: "Publish", exact: true })
      .click();
    await expect(manager.getByText("v2").first()).toBeVisible();
    await manager.getByRole("tab", { name: "Project link" }).click();
    await expect(manager.getByText("Updates available", { exact: true })).toBeVisible();
    await expect(manager.getByLabel("Pinned").locator("option:checked")).toHaveText("v1");
    await manager.getByRole("button", { name: "Close", exact: true }).click();
    await expect(card()).toHaveCSS("background-color", "rgb(0, 128, 0)");
    await expect(page.getByRole("button", { name: "Insert Card", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Insert Card Plus" })).toHaveCount(0);
  });

  await test.step("Accept all updates and the frame re-renders with v2", async () => {
    await openManager();
    await manager.getByRole("tab", { name: "Project link" }).click();
    await manager.getByRole("button", { name: /^Accept all/ }).click();
    await expect(manager.getByLabel("Pinned").locator("option:checked")).toHaveText("v2");
    await manager.getByRole("button", { name: "Close", exact: true }).click();
    await expect(card()).toHaveCSS("background-color", "rgb(128, 0, 128)");
    await expect(page.getByRole("button", { name: "Insert Card Plus" })).toBeVisible();
  });

  await test.step("Copy the library into the project", async () => {
    await openManager();
    await manager.getByRole("button", { name: "Copy into project…" }).click();
    const copy = page.getByRole("dialog", { name: "Copy into project library" });
    await expect(copy.getByRole("textbox", { name: "Tag prefix" })).toHaveValue("acme-copy");
    await copy.getByRole("button", { name: "Create copy" }).click();
    await expect(page.getByText("Library copied into this project.")).toBeVisible();
    await manager.getByRole("button", { name: "Close", exact: true }).click();
    // The copy lives in the project library with its own prefix; the global stays linked.
    const projectLibrary = page.getByRole("region", { name: "Project library" });
    await expect(projectLibrary.getByRole("button", { name: "Insert Card Plus" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Acme UI" })).toBeVisible();
  });
});

const TAILWIND_HOME = `<main data-vid="main0001" style="padding:40px;min-height:700px"><div data-vid="card0001" class="p-4 bg-blue-500">Utility box</div></main>`;
const BADGE_BUNDLE = `customElements.define("ext-badge", class extends HTMLElement {
  connectedCallback() { this.textContent = "Badge ready"; }
});`;

test("external imports: Tailwind utilities apply and an ESM bundle registers an external tag", async ({
  page,
  newProject,
}) => {
  test.setTimeout(240000);
  await newProject("Imports");
  const { content } = await seedFrame(page, TAILWIND_HOME);
  const box = content.getByText("Utility box");
  await expect(box).toHaveCSS("padding-top", "0px");

  const settings = page.getByRole("dialog", { name: "Project settings" });
  const imports = page.getByRole("dialog", { name: "External imports" });
  const openImports = async () => {
    if (!(await settings.isVisible())) {
      await page.getByRole("button", { name: "Main menu" }).click();
      await page.getByRole("menuitem", { name: "Project settings" }).click();
      await settings.getByRole("button", { name: "Imports" }).click();
    }
    await settings.getByRole("button", { name: "Manage imports…" }).click();
    await expect(imports).toBeVisible();
  };

  await test.step("Enable Tailwind and see the utilities apply without a reload", async () => {
    await openImports();
    await imports.getByRole("button", { name: "Tailwind", exact: true }).click();
    await imports.getByRole("switch", { name: "Enable Tailwind" }).click();
    await expect(imports.getByRole("status").filter({ hasText: /^Compiled/ })).toBeVisible({
      timeout: 30000,
    });
    await imports.getByRole("button", { name: "Close", exact: true }).click();
    await expect(box).toHaveCSS("padding-top", "16px", { timeout: 30000 });
    await expect(box).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  });

  await test.step("Upload an ESM bundle and instantiate its tag", async () => {
    await openImports();
    await imports.getByRole("button", { name: "ESM bundles", exact: true }).click();
    await imports.getByRole("textbox", { name: "Bundle name" }).fill("Badges");
    await imports.getByRole("textbox", { name: "Registered tags" }).fill("ext-badge");
    await imports.getByTestId("imports-esm-file").setInputFiles({
      name: "badge.js",
      mimeType: "text/javascript",
      buffer: Buffer.from(BADGE_BUNDLE),
    });
    await expect(imports.getByRole("switch", { name: "Load Badges in pages" })).toBeChecked();
    await imports.getByRole("button", { name: "Close", exact: true }).click();
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("tab", { name: "Components", exact: true }).click();
    const library = page.getByRole("region", { name: "Badges" });
    await expect(library.getByText("External", { exact: true }).first()).toBeVisible();
    await expect(content.locator("main")).toBeVisible({ timeout: 30000 });
    const main = await content.locator("main").boundingBox();
    if (!main) throw new Error("Missing main geometry");
    await page.mouse.dblclick(main.x + 40, main.y + main.height / 2);
    await library.getByRole("button", { name: "Insert ext-badge" }).click();
    await expect(content.locator("ext-badge")).toHaveText("Badge ready", { timeout: 30000 });
    // External tags are configured through attributes only: no editor for them.
    await expect(library.getByRole("button", { name: "Edit ext-badge" })).toHaveCount(0);
  });
});
