import { expect, test, type Locator, type Page } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({
  locale: "en-US",
  viewport: { width: 1920, height: 1080 },
  reducedMotion: "no-preference",
  actionTimeout: 15000,
});

const home = `<main data-vid="main0001" style="padding:80px;min-height:600px">
<h1 data-vid="head0001">Order</h1>
<label data-vid="gift0001"><input data-vid="tick0001" type="checkbox" id="gift">Gift wrap</label>
<input data-vid="note0001" aria-label="Gift note" id="note" hidden>
<a data-vid="link0001" href="/unbound">Delivery info</a>
<button data-vid="next0001" style="display:block;width:220px;height:60px;margin-top:40px">Continue</button>
<button data-vid="more0001" style="display:block;width:220px;height:60px;margin-top:40px">Preview</button>
<button data-vid="move0001" style="display:block;width:220px;height:60px;margin-top:40px">Animate</button>
</main>`;
const script = `document.querySelector("#gift").addEventListener("change",event=>{
 document.querySelector("#note").hidden=!event.target.checked;
});
document.querySelector("a").addEventListener("click",event=>{
 if(event.defaultPrevented)event.target.textContent="Stayed here";
});
document.querySelector("main").dataset.ready="yes";`;
const receipt = home
  .replace(">Order<", ">Receipt<")
  .replace(">Continue<", ">Return to order<")
  .replace("padding:80px", "padding:80px 280px");

async function write(page: Page, tab: "HTML" | "JS", value: string, existing?: string) {
  await page.getByRole("tab", { name: tab, exact: true }).click();
  const editor = page.getByTestId("code-editor");
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30000 });
  // The editor stays read-only until this client holds the page lock; edits made before are lost.
  await expect(editor.getByRole("textbox")).not.toHaveAttribute("aria-readonly", "true");
  // Replacing before the stored source has synced into the editor would merge both texts.
  if (existing) await expect(editor.locator(".view-lines")).toContainText(existing);
  await editor.click();
  // Control, not Meta: the editor selects all with it here, while Meta+A left the old text behind.
  await page.keyboard.press("Control+a");
  // Pasted, not typed: typing a multi-line script makes Monaco auto-close brackets and re-indent.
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

// The board selection surface receives pointer input above the sandboxed document.
async function center(locator: Locator, vertical = 0.5) {
  await expect(locator).toBeVisible({ timeout: 15000 });
  const box = await locator.boundingBox();
  if (!box) throw new Error("Missing canvas geometry");
  return { x: box.x + box.width / 2, y: box.y + box.height * vertical };
}

test("prototype interactions, navigation, smart animation and undoing a frame deletion", async ({
  page,
  request,
  context,
}) => {
  test.setTimeout(210000);
  const run = Date.now();
  const email = `e2e-prototype-${run}@example.com`;
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill("Prototype " + run);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/prototype-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Checkout");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Checkout" }).click();
  const shell = page.getByRole("region", { name: "Project editor" });
  const saved = shell.getByRole("status").filter({ hasText: "Saved" });
  await expect(saved).toBeVisible();
  const frames = page.locator("[data-node-type=frame]");
  const frame = (name: string) => frames.filter({ has: page.getByText(name, { exact: true }) });
  const first = frame("Basket");
  const second = frame("Basket copy");
  const tab = (name: string) => page.getByRole("tab", { name, exact: true }).click();
  const selectFrame = async (node: Locator, button: "left" | "right" = "left") => {
    const { x, y } = await center(node, 0.82);
    await page.mouse.click(x, y, { button });
  };
  await test.step("Create the page and duplicate its frame with matching element IDs", async () => {
    await shell.getByRole("button", { name: "New page", exact: true }).click();
    const name = shell.getByRole("textbox", { name: "Page name" });
    await name.fill("Basket");
    await name.press("Enter");
    await shell
      .getByRole("button", { name: "Screen: Basket", exact: true })
      .dragTo(shell.locator(".cv"), { targetPosition: { x: 80, y: 100 } });
    await expect(frames).toHaveCount(1);
    await shell.getByRole("button", { name: "Zoom to fit" }).click();
    await selectFrame(first);
    await tab("Code");
    await write(page, "HTML", home);
    await expect(
      first.frameLocator("iframe").getByRole("heading", { name: "Order" }),
    ).toBeVisible();
    await write(page, "JS", script);
    await expect(first.frameLocator("iframe").locator("main")).toHaveAttribute("data-ready", "yes");
    await tab("Design");
    await expect(saved).toBeVisible();
    await selectFrame(first, "right");
    await page.getByRole("menuitem", { name: "Duplicate page", exact: true }).click();
    await expect(frames).toHaveCount(2);
    await shell.getByRole("button", { name: "Zoom to fit" }).click();
    await expect(second.frameLocator("iframe").locator("main")).toHaveAttribute(
      "data-ready",
      "yes",
    );
    await selectFrame(second);
    await tab("Code");
    await write(page, "HTML", receipt, "Order");
    await expect(
      second.frameLocator("iframe").getByRole("heading", { name: "Receipt" }),
    ).toBeVisible();
    await tab("Prototype");
  });

  const summary = page.getByTestId("flow-summary");
  const choice = (name: string) => summary.getByRole("combobox", { name, exact: true });
  async function connect(source: Locator, label: string, destination: Locator) {
    const button = source.frameLocator("iframe").getByRole("button", { name: label, exact: true });
    const sourcePoint = await center(button);
    await page.mouse.dblclick(sourcePoint.x, sourcePoint.y);
    await tab("Prototype");
    const handle = page.getByRole("button", { name: "Connect to frame" });
    const start = await center(handle);
    const end = await center(destination);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await page.mouse.up();
    await expect(choice("Trigger")).toHaveValue("click");
    await expect(choice("Action")).toHaveValue("navigate");
    await expect(choice("Destination")).toHaveValue(
      (await destination.getAttribute("data-node-id"))!,
    );
  }
  const arrows = page.getByTestId("flow-arrows").locator("[data-flow-id]");
  const flag = page.getByRole("button", { name: "Starting point Checkout", exact: true });
  await test.step("Wire the buttons with the plus handle and set the starting point", async () => {
    await connect(first, "Continue", second);
    await choice("Type").selectOption("dissolve");
    await expect(choice("Type")).toHaveValue("dissolve");
    await connect(first, "Preview", second);
    await choice("Action").selectOption("overlay");
    await choice("Overlay position").selectOption("center");
    await choice("Type").selectOption("instant");
    await connect(first, "Animate", second);
    await choice("Type").selectOption("smart");
    await summary.getByLabel("Duration", { exact: true }).fill("1800");
    await connect(second, "Return to order", first);
    await choice("Action").selectOption("back");
    await expect(choice("Action")).toHaveValue("back");
    await expect(arrows).toHaveCount(3);
    await selectFrame(first);
    await tab("Prototype");
    await page.getByRole("switch", { name: "Start a flow here" }).click({ force: true });
    const name = page.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Checkout");
    await name.press("Enter");
    await expect(flag).toBeVisible();
    await expect(saved).toBeVisible();
  });

  const [viewer] = await Promise.all([
    context.waitForEvent("page"),
    shell.getByRole("button", { name: "Present", exact: true }).first().click(),
  ]);
  await expect(viewer).toHaveURL(/\/proto\//);
  const current = viewer.frameLocator("[data-current] iframe");
  const screen = async (name: string) =>
    expect(current.getByRole("heading", { name, exact: true })).toBeVisible({ timeout: 20000 });
  const note = current.getByRole("textbox", { name: "Gift note" });
  const click = (name: string) => current.getByRole("button", { name, exact: true }).click();
  await test.step("Run page logic and suppress a relative link without a flow", async () => {
    await screen("Order");
    await viewer.getByRole("button", { name: "Flows" }).click();
    await expect(viewer.getByRole("menuitemcheckbox", { name: "Checkout" })).toBeChecked();
    await viewer.keyboard.press("Escape");
    await expect(note).toBeHidden();
    await current.getByRole("checkbox", { name: "Gift wrap" }).check();
    await expect(note).toBeVisible();
    await note.fill("For Ada");
    await current.getByRole("link", { name: "Delivery info" }).click();
    await expect(current.getByRole("link", { name: "Stayed here" })).toBeVisible();
    await expect(note).toHaveValue("For Ada");
  });
  await test.step("Dismiss an overlay with the back action and preserve the base screen", async () => {
    await click("Preview");
    await screen("Receipt");
    await expect(viewer.locator("[data-current][data-position=center]")).toHaveCount(1);
    await expect(viewer.locator(".pv-layer")).toHaveCount(2);
    await click("Return to order");
    await screen("Order");
    await expect(note).toHaveValue("For Ada");
  });
  await test.step("Navigate and follow the authored back action", async () => {
    await click("Continue");
    await screen("Receipt");
    await expect(viewer.locator(".pv-layer")).toHaveCount(1);
    await click("Return to order");
    await screen("Order");
  });
  await test.step("Run smart animate on the matching element in the duplicate", async () => {
    await click("Animate");
    const overlay = viewer.locator("iframe.pv-smart");
    await expect(overlay).toBeAttached({ timeout: 15000 });
    await expect(overlay.contentFrame().locator('[data-vid="next0001"]')).toHaveCSS(
      "animation-duration",
      "1.8s",
    );
    await screen("Receipt");
    await expect(overlay).toHaveCount(0);
  });
  await viewer.close();
  await page.bringToFront();
  await test.step("Delete the source with its three links and start, then undo", async () => {
    await selectFrame(first);
    await page.keyboard.press("Delete");
    const dialog = page.getByRole("dialog", { name: "Delete this frame and its links?" });
    await expect(
      dialog.getByRole("list", { name: "Flows that will be deleted" }).getByRole("listitem"),
    ).toHaveCount(3);
    await expect(
      dialog.getByRole("list", { name: "Starting points that will be deleted" }),
    ).toContainText("Checkout");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(frames).toHaveCount(1);
    await expect(page.getByTestId("flow-arrows")).toBeAttached();
    await expect(arrows).toHaveCount(0);
    await expect(flag).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+z");
    await expect(frames).toHaveCount(2);
    await expect(arrows).toHaveCount(3);
    await expect(flag).toBeVisible();
  });
});
