import { expect, test, type Locator, type Page } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({
  locale: "en-US",
  viewport: { width: 1920, height: 1080 },
  actionTimeout: 15000,
});

const markup = (box: string) => `<main data-vid="main0001" style="padding:40px;min-height:700px">
<h1 data-vid="head0001">Sign up</h1>
<label data-vid="labl0001">Full name <input data-vid="name0001" id="name" aria-label="Full name"></label>
<label data-vid="labl0002">${box}</label>
<div data-vid="xtra0001" id="extra" hidden><label data-vid="labl0003">Company <input data-vid="comp0001" aria-label="Company name"></label></div>
<button data-vid="send0001" id="send" style="display:block;margin-top:24px">Continue</button>
<output data-vid="rand0001" id="rand"></output>
</main>`;
const box = `<input data-vid="bizz0001" id="biz" type="checkbox"> Business account`;
const page0 = markup(box);
const script = `document.querySelector("#biz")?.addEventListener("change", (event) => {
  document.querySelector("#extra").hidden = !event.target.checked;
});
document.querySelector("#rand").textContent = String(Math.random());`;
const hoverStyle = `#send:hover { background: rgb(255, 0, 0); color: rgb(255, 255, 255); }`;

async function write(page: Page, tab: "HTML" | "JS" | "CSS", value: string, existing?: string) {
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  await page.getByRole("tab", { name: tab, exact: true }).click();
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

test("snapshots: record a state, quick hover state, repair, broken target and deterministic replay", async ({
  page,
  request,
}) => {
  test.setTimeout(300000);
  const run = Date.now();
  const email = `e2e-snapshots-${run}@example.com`;
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill("Snapshots " + run);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/snapshots-/);
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Forms");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Forms" }).click();
  const shell = page.getByRole("region", { name: "Project editor" });
  const saved = shell.getByRole("status").filter({ hasText: "Saved" });
  await expect(saved).toBeVisible();
  const frames = page.locator("[data-node-type=frame]");
  const doc = (index: number) => frames.nth(index).frameLocator("iframe");

  await test.step("Create a form page", async () => {
    await shell.getByRole("button", { name: "New page", exact: true }).click();
    const name = shell.getByRole("textbox", { name: "Page name" });
    await name.fill("Signup");
    await name.press("Enter");
    await shell
      .getByRole("button", { name: "Screen: Signup", exact: true })
      .dragTo(shell.locator(".cv"), { targetPosition: { x: 80, y: 100 } });
    await expect(frames).toHaveCount(1);
    await shell.getByRole("button", { name: "Zoom to fit" }).click();
    const point = await center(frames.first(), 0.9);
    await page.mouse.click(point.x, point.y);
    await write(page, "HTML", page0);
    await expect(doc(0).getByRole("heading", { name: "Sign up" })).toBeVisible();
    await write(page, "JS", script);
    await write(page, "CSS", hoverStyle);
    await expect(doc(0).locator("#rand")).not.toBeEmpty();
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await expect(saved).toBeVisible();
  });
  const selectFrame = async (index: number, button: "left" | "right" = "left") => {
    const point = await center(frames.nth(index), 0.97);
    await page.mouse.click(point.x, point.y, { button });
  };
  const recorder = page.getByRole("dialog", { name: "Record state" });
  let random = "";

  await test.step("Record typing and a checkbox, then edit the typed text in the timeline", async () => {
    await selectFrame(0, "right");
    await page.getByRole("menuitem", { name: "Duplicate as state", exact: true }).click();
    await expect(frames).toHaveCount(2);
    await expect(recorder.getByText("Recording", { exact: true })).toBeVisible({ timeout: 30000 });
    await expect(doc(1).getByRole("heading", { name: "Sign up" })).toBeVisible();
    await doc(1).getByRole("textbox", { name: "Full name" }).fill("Ada");
    await doc(1).getByRole("checkbox", { name: "Business account" }).check();
    await expect(doc(1).getByRole("textbox", { name: "Company name" })).toBeVisible();
    await recorder.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(recorder.getByText("Paused", { exact: true })).toBeVisible();
    const steps = recorder.locator(".recorder-steps li");
    await expect(steps).toHaveCount(2);
    await expect(steps.nth(0)).toContainText("Type");
    await expect(steps.nth(1)).toContainText("Check");
    await recorder.getByRole("textbox", { name: "Typed text" }).fill("Grace");
    await recorder.getByRole("textbox", { name: "Snapshot name" }).fill("Business");
    await recorder.getByRole("button", { name: "Save as snapshot" }).click();
    await expect(recorder).toBeHidden();
    // Frames outside the camera stay thumbnails: fit both so they render live.
    await shell.getByRole("button", { name: "Zoom to fit" }).click();
  });

  await test.step("The new frame shows the recorded state", async () => {
    await expect(doc(1).getByRole("textbox", { name: "Full name" })).toHaveValue("Grace", {
      timeout: 30000,
    });
    await expect(doc(1).getByRole("checkbox", { name: "Business account" })).toBeChecked();
    await expect(doc(1).getByRole("textbox", { name: "Company name" })).toBeVisible();
    // The source frame keeps the default state.
    await expect(doc(0).getByRole("textbox", { name: "Full name" })).toHaveValue("");
    await expect(doc(0).getByRole("checkbox", { name: "Business account" })).not.toBeChecked();
    await expect(doc(0).locator("#extra")).toBeHidden();
  });

  await test.step("A page using Math.random renders identically on reload", async () => {
    random = (await doc(1).locator("#rand").textContent()) ?? "";
    expect(random).not.toBe("");
    await expect(saved).toBeVisible();
    await page.reload();
    await expect(frames).toHaveCount(2);
    await shell.getByRole("button", { name: "Zoom to fit" }).click();
    await expect(doc(1).getByRole("checkbox", { name: "Business account" })).toBeChecked({
      timeout: 30000,
    });
    await expect(doc(1).locator("#rand")).toHaveText(random);
  });

  await test.step("Add a hover quick state on a button", async () => {
    const button = doc(0).getByRole("button", { name: "Continue" });
    const point = await center(button);
    await page.mouse.dblclick(point.x, point.y);
    await page.mouse.click(point.x, point.y, { button: "right" });
    await page.getByRole("menuitem", { name: "Set hover", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Set hover" });
    await dialog.getByRole("textbox", { name: "Snapshot name" }).fill("Hovered");
    await dialog.getByRole("button", { name: "Apply state" }).click();
    await expect(doc(0).locator("#send")).toHaveClass(/virta-force-hover/, { timeout: 30000 });
    await expect(doc(0).locator("#send")).toHaveCSS("background-color", "rgb(255, 0, 0)");
    await expect(doc(1).locator("#send")).not.toHaveClass(/virta-force-hover/);
    await expect(saved).toBeVisible();
  });

  const unlabeled = markup(`<input id="biz" type="checkbox"> Business account`);
  await test.step("Remove a vid so the snapshot resolves by fallback, then accept the repair", async () => {
    await selectFrame(1);
    await write(page, "HTML", unlabeled, "Business account");
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await expect(doc(1).getByRole("checkbox", { name: "Business account" })).toBeChecked({
      timeout: 30000,
    });
    await expect(doc(1).getByRole("textbox", { name: "Full name" })).toHaveValue("Grace");
    const repair = page.getByRole("button", { name: "Needs repair" });
    await expect(repair).toBeVisible({ timeout: 30000 });
    // The selection surface steps aside once the pointer is over the badge.
    const at = await center(repair);
    await page.mouse.move(at.x, at.y);
    await repair.click();
    const dialog = page.getByRole("dialog", { name: "Repair snapshot" });
    await dialog.getByRole("button", { name: "Accept", exact: true }).click();
    await dialog.getByRole("button", { name: "Save repaired snapshot" }).click();
    await expect(page.getByRole("button", { name: "Needs repair" })).toHaveCount(0);
    await expect(doc(1).getByRole("checkbox", { name: "Business account" })).toBeChecked();
  });

  await test.step("Break a target completely and see the error badge", async () => {
    await selectFrame(1);
    await write(page, "HTML", markup("Business account"), "Business account");
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    const badge = page.getByTestId("frame-snapshot-error");
    await expect(badge).toBeVisible({ timeout: 30000 });
    await expect(badge).toHaveAttribute("aria-label", /^Action 2 failed/);
    // The replay stops where the action broke: the typed text before it is still applied.
    await expect(doc(1).getByRole("textbox", { name: "Full name" })).toHaveValue("Grace");
    await expect(doc(1).getByRole("checkbox")).toHaveCount(0);
  });
});
