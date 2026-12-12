import { expect, test, type Locator, type Page } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(page.request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
}

const frames = (page: Page) => page.locator("[data-node-type=frame]");

/** The text Monaco shows (visible lines; Monaco renders spaces as no-break spaces). */
async function shownCode(page: Page): Promise<string> {
  const text = await page.getByTestId("code-editor").locator(".view-lines").innerText();
  return text.replaceAll("\u00a0", " ");
}

/** The code without whitespace: Monaco splits tokens into spans, which reads as spaces. */
const compact = (code: string) => code.replace(/\s+/g, "");

/**
 * Puts `text` in a code tab once the editor is writable (this client holds the lock). `type`
 * inserts it as one input into the focused editor, as typing does, and is meant for an empty tab;
 * `replace` swaps the whole text through the editor model, which is exact where select-all and
 * the language services (completion, format on type) are not.
 */
async function writeTab(
  page: Page,
  tab: "HTML" | "CSS" | "JS",
  text: string,
  mode: "type" | "replace" = "replace",
) {
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  await page.getByRole("tab", { name: tab, exact: true }).click();
  const editor = page.getByTestId("code-editor");
  await expect(editor.locator(".view-lines")).toBeVisible({ timeout: 30_000 });
  // Focusing the editor takes the page lock; until it is held the editor stays read only.
  await expect(async () => {
    await editor.click();
    await expect(editor.locator(".monaco-editor")).toHaveClass(/\bfocused\b/, { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(editor.getByRole("textbox")).not.toHaveAttribute("aria-readonly", "true", {
    timeout: 30_000,
  });
  if (mode === "type") {
    await page.keyboard.insertText(text);
    return;
  }
  await page.evaluate(`(async () => {
    const { monaco } = await import("/src/editor/code/monaco-setup.ts");
    const root = document.querySelector("[data-testid=code-editor]");
    const instance = monaco.editor.getEditors().find((candidate) => root.contains(candidate.getDomNode()));
    if (!instance) throw new Error("The code editor is not mounted");
    instance.executeEdits("e2e", [{ range: instance.getModel().getFullModelRange(), text: ${JSON.stringify(text)} }]);
  })()`);
}

const PAGE_HTML = [
  '<main style="padding: 16px">',
  "<h1>Pricing</h1>",
  '<form><input name="q" aria-label="Query"><button type="submit">Send</button></form>',
  '<p id="out">idle</p>',
  "</main>",
].join("\n");

const PAGE_JS = [
  "document.body.dataset.boot = String(Math.random());",
  "let ticks = 0;",
  "setInterval(() => { ticks += 1; document.body.dataset.ticks = String(ticks); }, 50);",
  'try { localStorage.setItem("k", "v"); document.body.dataset.storage = localStorage.getItem("k") ?? "none"; }',
  'catch { document.body.dataset.storage = "error"; }',
  "document.body.dataset.origin = window.origin;",
  'document.querySelector("form").addEventListener("submit", (event) => {',
  "  event.preventDefault();",
  '  document.getElementById("out").textContent = "Hello " + new FormData(event.target).get("q");',
  "});",
].join("\n");

async function boardRect(page: Page, node: Locator) {
  const box = await node.boundingBox();
  if (!box) throw new Error("The node is not on screen");
  return box;
}

/** How many frame thumbnails the editor has stored in IndexedDB for the signed-in user. */
function storedThumbnails(page: Page): Promise<number> {
  return page.evaluate<number>(`(async () => {
    const databases = await indexedDB.databases();
    const name = databases.find((database) => database.name?.startsWith("virta-thumbnails"))?.name;
    if (!name) return 0;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction("thumbnails").objectStore("thumbnails").count();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  })()`);
}

/** The source line the code cursor is on, read from the editor model. */
function cursorLine(page: Page): Promise<string> {
  return page.evaluate<string>(`(async () => {
    const { monaco } = await import("/src/editor/code/monaco-setup.ts");
    const root = document.querySelector("[data-testid=code-editor]");
    const instance = monaco.editor.getEditors().find((candidate) => root.contains(candidate.getDomNode()));
    const position = instance?.getPosition();
    return position ? instance.getModel().getLineContent(position.lineNumber) : "";
  })()`);
}

/** The node's rectangle once the camera has stopped moving (zoom animations settle). */
async function settledRect(page: Page, node: Locator) {
  let previous = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await boardRect(page, node));
        const same = now === previous;
        previous = now;
        return same;
      },
      { intervals: [150] },
    )
    .toBe(true);
  return boardRect(page, node);
}

test("canvas and pages: boards, frames, live code, modes, zoom, locks and Focus", async ({
  page,
  browser,
}) => {
  test.setTimeout(420_000);
  const run = Date.now();
  const ownerName = `e2e-m1-a-${run}`;
  const memberName = `e2e-m1-b-${run}`;
  const memberEmail = `${memberName}@example.com`;
  await signIn(page, `${ownerName}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Canvas ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/canvas-/);

  await page.getByRole("button", { name: "Members" }).click();
  const members = page.getByRole("dialog", { name: "Workspace members" });
  await members.getByRole("textbox", { name: "Email address to invite" }).fill(memberEmail);
  await members.getByRole("combobox", { name: "Role for the new member" }).selectOption("editor");
  await members.getByRole("button", { name: "Send invite" }).click();
  await expect(members.getByRole("combobox", { name: /^Role of e2e-m1-b/ })).toHaveValue("editor");
  await members.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Storefront");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Storefront" }).click();
  const shell = page.getByRole("region", { name: "Project editor" });
  await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const canvas = shell.locator(".cv");
  const boards = shell.getByRole("group", { name: "Boards" });

  await test.step("a second board is created and holds its own frames", async () => {
    await expect(boards.getByRole("button", { name: "Board 1", exact: true })).toBeVisible();
    await shell.getByRole("button", { name: "New board" }).click();
    await expect(boards.getByRole("button", { name: "Board 2", exact: true })).toBeVisible();
    await expect(frames(page)).toHaveCount(0);
  });

  await test.step("the frame tool draws a frame and creates its page", async () => {
    await canvas.click({ position: { x: 600, y: 600 } });
    await page.keyboard.press("f");
    const origin = await boardRect(page, canvas);
    await page.mouse.move(origin.x + 150, origin.y + 120);
    await page.mouse.down();
    await page.mouse.move(origin.x + 350, origin.y + 250, { steps: 6 });
    await page.mouse.move(origin.x + 550, origin.y + 420, { steps: 6 });
    await page.mouse.up();
    await expect(frames(page)).toHaveCount(1);
    await expect(shell.getByRole("button", { name: "Screen: Page 1", exact: true })).toBeVisible();
    await expect(frames(page).getByText("Custom 400")).toBeVisible();

    // Frames belong to their board: the first one has none.
    await boards.getByRole("button", { name: "Board 1", exact: true }).click();
    await expect(frames(page)).toHaveCount(0);
    await boards.getByRole("button", { name: "Board 2", exact: true }).click();
    await expect(frames(page)).toHaveCount(1);
  });

  const frame = frames(page).first();
  const frameId = (await frame.getAttribute("data-node-id")) ?? "";
  expect(frameId).not.toBe("");
  const node = page.locator(`[data-node-id="${frameId}"]`);
  const content = page.frameLocator(`[data-node-id="${frameId}"] iframe`);
  await expect(node.locator("iframe")).toHaveAttribute("sandbox", /^allow-scripts/);
  const selectFrame = async () => {
    const box = await boardRect(page, node);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await selectFrame();

  await test.step("HTML typed in Monaco renders in the frame and gets data-vid after a pause", async () => {
    await writeTab(page, "HTML", PAGE_HTML, "type");
    await expect(content.getByRole("heading", { name: "Pricing" })).toBeVisible({
      timeout: 15_000,
    });
    await expect
      .poll(async () => (await shownCode(page)).match(/data-vid="[0-9a-z]{8}"/g)?.length ?? 0, {
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(5);
    await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  });

  await test.step("the page script runs sandboxed: opaque origin, in-memory storage", async () => {
    await expect(node.locator("iframe")).not.toHaveAttribute("sandbox", /allow-same-origin/);
    await writeTab(page, "JS", PAGE_JS, "type");
    const body = content.locator("body");
    await expect(body).toHaveAttribute("data-storage", "v", { timeout: 15_000 });
    await expect(body).toHaveAttribute("data-origin", "null");
  });

  const memberContext = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });
  try {
    const member = await memberContext.newPage();
    const memberContent = member.frameLocator(`[data-node-id="${frameId}"] iframe`);

    await test.step("a second user sees the edits live and cannot type while the lock is held", async () => {
      await member.goto(await magicLinkFor(member.request, memberEmail));
      await member.goto(page.url());
      await member
        .getByRole("group", { name: "Boards" })
        .getByRole("button", { name: "Board 2", exact: true })
        .click();
      await expect(member.locator(`[data-node-id="${frameId}"]`)).toBeVisible();
      await expect(memberContent.getByRole("heading", { name: "Pricing" })).toBeVisible({
        timeout: 15_000,
      });
      const box = await boardRect(member, member.locator(`[data-node-id="${frameId}"]`));
      await member.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await member.getByRole("tab", { name: "Code", exact: true }).click();
      const memberEditor = member.getByTestId("code-editor");
      await expect(memberEditor.locator(".view-lines")).toBeVisible({ timeout: 30_000 });
      await expect(member.getByText("Read only", { exact: true })).toBeVisible({ timeout: 15_000 });
      await member.getByRole("tab", { name: "HTML", exact: true }).click();
      await memberEditor.click();
      await member.keyboard.type("intruder");
      await expect.poll(() => shownCode(member)).not.toContain("intruder");

      // The holder edits the CSS: it hot-swaps in the other client too.
      await writeTab(page, "CSS", "h1{color:rgb(255,0,0)}");
      await expect(memberContent.getByRole("heading", { name: "Pricing" })).toHaveCSS(
        "color",
        "rgb(255, 0, 0)",
        { timeout: 15_000 },
      );
    });

    await test.step("a CSS edit and Format document never reload the page", async () => {
      const body = content.locator("body");
      await expect(content.getByRole("heading", { name: "Pricing" })).toHaveCSS(
        "color",
        "rgb(255, 0, 0)",
        { timeout: 15_000 },
      );
      const boot = (await body.getAttribute("data-boot")) ?? "";
      expect(boot).not.toBe("");
      const tickCount = async () => Number((await body.getAttribute("data-ticks")) ?? "0");
      await expect.poll(tickCount, { timeout: 15_000 }).toBeGreaterThanOrEqual(30);
      const before = await tickCount();

      await writeTab(page, "CSS", "h1{color:rgb(0,0,255)}");
      await expect(content.getByRole("heading", { name: "Pricing" })).toHaveCSS(
        "color",
        "rgb(0, 0, 255)",
        { timeout: 15_000 },
      );
      await expect.poll(async () => compact(await shownCode(page))).toBe("h1{color:rgb(0,0,255)}");
      await page.getByRole("button", { name: "Format document" }).click();
      await expect
        .poll(async () => compact(await shownCode(page)), { timeout: 15_000 })
        .toBe("h1{color:rgb(0,0,255);}");
      // Well past the reload debounce (300 ms): the counter ran on without resetting.
      await expect.poll(tickCount, { timeout: 15_000 }).toBeGreaterThanOrEqual(before + 20);
      await expect(body).toHaveAttribute("data-boot", boot);
    });
  } finally {
    await memberContext.close();
  }

  await test.step("duplicating as breakpoint adds a frame per project breakpoint", async () => {
    const box = await boardRect(page, node);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
    await page.getByRole("menuitem", { name: "Duplicate as breakpoint" }).click();
    await expect(frames(page)).toHaveCount(4);
    await expect(frames(page).getByText("Desktop 1440")).toBeVisible();
    await expect(frames(page).getByText("Tablet 768")).toBeVisible();
    await expect(frames(page).getByText("Mobile 390")).toBeVisible();
  });

  await test.step("panning moves the board; below 25% zoom a thumbnail replaces the iframe", async () => {
    const zoom = shell.getByRole("button", { name: "Zoom menu" }).first();
    const zoomToSelection = async () => {
      await zoom.click();
      await page.getByRole("menuitem", { name: "Zoom to selection" }).click();
    };
    const zoomValue = async () => Number.parseInt((await zoom.innerText()).replace("%", ""), 10);
    await shell.getByRole("button", { name: "Zoom to fit" }).click();
    await settledRect(page, node);
    await selectFrame();
    await zoomToSelection();
    const before = await settledRect(page, node);
    expect(await zoomValue()).toBeGreaterThanOrEqual(25);
    await expect(node.locator("iframe")).toHaveCount(1);
    await expect(node.locator("img.fr-thumb")).toHaveCount(0);

    await canvas.hover();
    await page.mouse.wheel(0, 120);
    await expect
      .poll(async () => (await boardRect(page, node)).y, { timeout: 5_000 })
      .toBeLessThan(before.y);
    await zoomToSelection();
    await settledRect(page, node);

    // The runtime captures the live frame; the thumbnails are kept in IndexedDB.
    await expect.poll(() => storedThumbnails(page), { timeout: 60_000 }).toBeGreaterThan(0);
    const out = shell.getByRole("button", { name: "Zoom out" });
    while ((await zoomValue()) >= 25) {
      const was = await zoomValue();
      await out.click();
      await expect.poll(zoomValue, { timeout: 5_000 }).toBeLessThan(was);
    }
    await expect(frames(page).locator("iframe")).toHaveCount(0);
    await expect(node.locator("img.fr-thumb")).toHaveCount(1);

    // Back in range the live iframe returns in place of the thumbnail.
    await zoomToSelection();
    await expect(node.locator("iframe")).toHaveCount(1, { timeout: 15_000 });
    await expect(node.locator("img.fr-thumb")).toHaveCount(0);
    await settledRect(page, node);
  });

  await test.step("interaction mode hands the pointer and keys to the page: a form works", async () => {
    await selectFrame();
    await page.keyboard.press("Enter");
    const banner = shell.getByRole("status").filter({ hasText: "Interacting with" });
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute("data-mode", "interact");
    await content.getByRole("textbox", { name: "Query" }).fill("Ada");
    await content.getByRole("button", { name: "Send" }).click();
    await expect(content.locator("#out")).toHaveText("Hello Ada");
    await page.keyboard.press("Escape");
    await expect(banner).toBeHidden();
  });

  await test.step("edit mode: clicking an element moves the code cursor to its tag", async () => {
    await page.getByRole("tab", { name: "Code", exact: true }).click();
    await page.getByRole("tab", { name: "HTML", exact: true }).click();
    const editor = page.getByTestId("code-editor");
    await expect(editor.locator(".view-lines")).toBeVisible();

    // A double click on the main element's padding enters edit mode and selects it.
    const main = content.locator("main");
    const mainBox = await boardRect(page, main.first());
    await page.mouse.dblclick(mainBox.x + 3, mainBox.y + mainBox.height / 2);
    const banner = shell.getByRole("status").filter({ hasText: "Editing" });
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute("data-mode", "edit");
    await expect.poll(() => cursorLine(page), { timeout: 15_000 }).toContain("<main");
    await expect(editor.locator(".cv-sel-line")).toHaveCount(1);

    const heading = content.getByRole("heading", { name: "Pricing" });
    const headingBox = await boardRect(page, heading);
    await page.mouse.click(
      headingBox.x + headingBox.width / 2,
      headingBox.y + headingBox.height / 2,
    );
    await expect.poll(() => cursorLine(page), { timeout: 15_000 }).toContain("<h1");

    const button = content.getByRole("button", { name: "Send" });
    const buttonBox = await boardRect(page, button);
    await page.mouse.click(buttonBox.x + buttonBox.width / 2, buttonBox.y + buttonBox.height / 2);
    await expect.poll(() => cursorLine(page), { timeout: 15_000 }).toContain("<button");

    await page.keyboard.press("Escape");
    await expect(banner).toBeHidden();
  });

  await test.step("Cmd/Ctrl+\\ switches to Focus, keeps the frame in place and survives a reload", async () => {
    await selectFrame();
    const app = page.locator(".v-app");
    await expect(app).toHaveAttribute("data-mode", "classic");
    const before = await boardRect(page, node);
    const selection = page.locator(".sel-box").first();
    await expect(selection).toBeVisible();
    const saved = page.waitForResponse(
      (response) => response.url().endsWith("/me/preferences") && response.ok(),
    );
    await page.keyboard.press("ControlOrMeta+Backslash");
    await expect(app).toHaveAttribute("data-mode", "focus");
    await saved;
    await expect(selection).toBeVisible();
    await expect
      .poll(async () => Math.abs((await boardRect(page, node)).x - before.x), { timeout: 5_000 })
      .toBeLessThanOrEqual(2);
    expect(Math.abs((await boardRect(page, node)).y - before.y)).toBeLessThanOrEqual(2);

    await page.reload();
    await expect(page.locator(".v-app")).toHaveAttribute("data-mode", "focus");

    const restored = page.waitForResponse(
      (response) => response.url().endsWith("/me/preferences") && response.ok(),
    );
    await page.getByRole("radio", { name: "Classic" }).click();
    await expect(page.locator(".v-app")).toHaveAttribute("data-mode", "classic");
    await restored;
  });
});
