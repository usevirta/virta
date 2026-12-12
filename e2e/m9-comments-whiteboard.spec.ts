import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { test as editorTest } from "./helpers/editor";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 }, actionTimeout: 15000 });

type Participants = {
  owner: Page;
  guest: Page;
  guestContext: BrowserContext;
  guestName: string;
  guestEmail: string;
  projectName: string;
  editorUrl: string;
};

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(page.request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
}

/** An owner with a project, and an invited editor who has it open too. */
async function openTogether(page: Page, browser: Browser, label: string): Promise<Participants> {
  const run = `${Date.now()}`;
  const guestName = `e2e-${label}-guest-${run}`;
  const guestEmail = `${guestName}@example.com`;
  await signIn(page, `e2e-${label}-owner-${run}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${label} ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/studio-/);
  await page.getByRole("button", { name: "Members" }).click();
  const members = page.getByRole("dialog", { name: "Workspace members" });
  await members.getByRole("textbox", { name: "Email address to invite" }).fill(guestEmail);
  await members.getByRole("combobox", { name: "Role for the new member" }).selectOption("editor");
  await members.getByRole("button", { name: "Send invite" }).click();
  await expect(members.getByRole("combobox", { name: /^Role of e2e-/ }).first()).toBeVisible();
  await members.getByRole("button", { name: "Close" }).click();
  const projectName = `Review ${run}`;
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill(projectName);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: projectName }).click();
  const editor = page.getByRole("region", { name: "Project editor" });
  await expect(editor.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const editorUrl = page.url();
  const guestContext = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });
  const guest = await guestContext.newPage();
  await guest.goto(await magicLinkFor(guest.request, guestEmail));
  await guest.goto(editorUrl);
  await expect(
    guest.getByRole("region", { name: "Project editor" }).getByRole("status").filter({
      hasText: "Saved",
    }),
  ).toBeVisible();
  return { owner: page, guest, guestContext, guestName, guestEmail, projectName, editorUrl };
}

async function boardPoint(page: Page, x: number, y: number) {
  const box = await page.locator(".cv").boundingBox();
  if (!box) throw new Error("The board is not on screen");
  return { x: box.x + x, y: box.y + y };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

async function png(page: Page) {
  const data = await page.evaluate<string>(`(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 32;
    const context = canvas.getContext("2d");
    context.fillStyle = "teal";
    context.fillRect(0, 0, 48, 32);
    return canvas.toDataURL();
  })()`);
  return {
    name: "moodboard.png",
    mimeType: "image/png",
    buffer: Buffer.from(data.slice(data.indexOf(",") + 1), "base64"),
  };
}

test("whiteboard: nodes, connectors, sections, groups, dot voting and a shared timer", async ({
  page,
  browser,
}) => {
  test.setTimeout(300000);
  const { owner, guest, guestContext } = await openTogether(page, browser, "board");
  try {
    const nodes = (client: Page, type: string) => client.locator(`[data-node-type=${type}]`);
    const sticky = nodes(owner, "sticky");

    await test.step("Create stickies and shapes that the other user sees", async () => {
      for (const [index, [label, x]] of (
        [
          ["Idea A", 350],
          ["Idea B", 650],
        ] as const
      ).entries()) {
        await owner.keyboard.press("n");
        const at = await boardPoint(owner, x, 200);
        await owner.mouse.click(at.x, at.y);
        await expect(sticky).toHaveCount(index + 1);
        // Open the in-place editor the way a user would after placing the note.
        await owner.mouse.dblclick(at.x + 40, at.y + 40);
        const field = owner.getByRole("textbox", { name: "Edit text" });
        await field.fill(label);
        await field.press("Escape");
        await expect(field).toBeHidden();
      }
      await expect(sticky).toHaveCount(2);
      await expect(sticky.first()).toContainText("Idea A");
      await owner.keyboard.press("r");
      await drag(owner, await boardPoint(owner, 350, 420), await boardPoint(owner, 470, 500));
      await owner.keyboard.press("o");
      await drag(owner, await boardPoint(owner, 650, 420), await boardPoint(owner, 770, 500));
      await expect(nodes(owner, "shape")).toHaveCount(2);
      await expect(nodes(guest, "sticky")).toHaveCount(2);
      await expect(nodes(guest, "shape")).toHaveCount(2);
    });

    await test.step("Draw a connector between two stickies and see it follow a moved sticky", async () => {
      const center = async (locator: ReturnType<typeof nodes>) => {
        const box = await locator.boundingBox();
        if (!box) throw new Error("Missing node geometry");
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      };
      const a = await center(sticky.first());
      const b = await center(sticky.nth(1));
      await owner.keyboard.press("x");
      await drag(owner, a, b);
      await expect(nodes(owner, "connector")).toHaveCount(1);
      await expect(nodes(guest, "connector")).toHaveCount(1);
      const line = nodes(owner, "connector").locator(".wb-connector__line");
      const before = await line.getAttribute("d");
      await drag(owner, b, { x: b.x, y: b.y + 90 });
      await expect.poll(() => line.getAttribute("d")).not.toBe(before);
    });

    await test.step("Draw a freehand stroke and place an image", async () => {
      await owner.keyboard.press("p");
      const start = await boardPoint(owner, 350, 600);
      await owner.mouse.move(start.x, start.y);
      await owner.mouse.down();
      for (let step = 1; step <= 12; step++) {
        await owner.mouse.move(start.x + step * 12, start.y + Math.sin(step / 2) * 30);
      }
      await owner.mouse.up();
      await expect(nodes(owner, "freehand")).toHaveCount(1);
      await owner.keyboard.press("m");
      const at = await boardPoint(owner, 650, 580);
      await owner.mouse.click(at.x, at.y);
      const picker = owner.getByRole("dialog", { name: "Choose an asset" });
      await picker.getByTestId("assets-file").setInputFiles(await png(owner));
      await picker.getByRole("listitem").getByText("moodboard.png").click();
      await expect(nodes(owner, "image")).toHaveCount(1);
      await expect(nodes(guest, "freehand")).toHaveCount(1);
      await expect(nodes(guest, "image")).toHaveCount(1);
    });

    await test.step("Wrap the shapes in a section", async () => {
      await owner.keyboard.press("s");
      await drag(owner, await boardPoint(owner, 320, 390), await boardPoint(owner, 800, 530));
      await expect(nodes(owner, "section")).toHaveCount(1);
      await expect(nodes(guest, "section")).toHaveCount(1);
    });

    await test.step("Group the two stickies", async () => {
      await owner.keyboard.press("v");
      for (const index of [0, 1]) {
        const box = await sticky.nth(index).boundingBox();
        if (!box) throw new Error("Missing sticky geometry");
        if (index) await owner.keyboard.down("Shift");
        await owner.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        if (index) await owner.keyboard.up("Shift");
      }
      await owner.keyboard.press("ControlOrMeta+g");
      await expect(nodes(owner, "group")).toHaveCount(1);
      await expect(nodes(guest, "group")).toHaveCount(1);
    });

    await test.step("Run a dot voting session that both users take part in", async () => {
      await owner.keyboard.press("Escape");
      await owner.getByRole("button", { name: "Whiteboard tools" }).click();
      await owner.getByRole("menuitem", { name: "Dot voting" }).click();
      const panel = owner.getByRole("dialog", { name: "Dot voting" });
      await panel.getByRole("button", { name: "Start voting" }).click();
      await expect(panel).toBeHidden();
      const chip = (client: Page) => client.getByRole("button", { name: /votes left$/ });
      await expect(chip(owner)).toContainText("5 of 5 votes left");
      await expect(chip(guest)).toContainText("5 of 5 votes left");

      for (const [client, count] of [
        [owner, 2],
        [guest, 1],
      ] as const) {
        await chip(client).click();
        const votes = client.getByRole("dialog", { name: "Dot voting" });
        for (let i = 0; i < count; i++) {
          await votes
            .getByRole("button", { name: /^Vote for / })
            .first()
            .click();
        }
        await votes.getByRole("button", { name: "Hide" }).click();
        await expect(chip(client)).toContainText(`${5 - count} of 5 votes left`);
      }

      await chip(owner).click();
      const panel2 = owner.getByRole("dialog", { name: "Dot voting" });
      await panel2.getByRole("button", { name: "End and show results" }).click();
      await expect(panel2.getByText("Ended")).toBeVisible();
      await expect(panel2.getByText("Votes · 3")).toContainText("Participants · 2");
      await panel2.getByRole("button", { name: "Close" }).last().click();
      const results = guest.getByRole("button", { name: "Results" });
      await expect(results).toBeVisible();
      await results.click();
      await expect(guest.getByText("Votes · 3")).toBeVisible();
      await guest
        .getByRole("dialog", { name: "Dot voting" })
        .getByRole("button", { name: "Close" })
        .last()
        .click();
    });

    await test.step("Share a timer between both users", async () => {
      await owner.getByRole("button", { name: "Whiteboard tools" }).click();
      await owner.getByRole("menuitem", { name: "Timer" }).click();
      const timer = owner.getByRole("dialog", { name: "Timer" });
      await timer.getByRole("button", { name: "3 min" }).click();
      await timer.getByRole("button", { name: "Start", exact: true }).click();
      await timer.getByRole("button", { name: "Close" }).first().click();
      const ticking = (client: Page) => client.getByRole("button", { name: /· Timer$/ });
      await expect(ticking(owner)).toContainText(/0[23]:\d\d/);
      await expect(ticking(guest)).toContainText(/0[23]:\d\d/);
      await ticking(owner).click();
      const open = owner.getByRole("dialog", { name: "Timer" });
      await open.getByRole("button", { name: "Pause" }).click();
      await expect(ticking(guest).getByText("Paused")).toHaveCount(0);
      await open.getByRole("button", { name: "Reset" }).click();
      await open.getByRole("button", { name: "Close" }).first().click();
      await expect(ticking(guest)).toBeHidden();
    });
  } finally {
    await guestContext.close();
  }
});

const MAIL_API = `http://localhost:${process.env["MAIL_UI_HOST_PORT"] ?? "8035"}/api/v1`;

/** Replaces the text of the Monaco editor in `scope`; pasted, since typing makes Monaco close brackets. */
async function paste(page: Page, scope: Locator, value: string) {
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

const page_html = (top: number, button = true) =>
  `<main data-vid="main0001" style="padding:40px;min-height:700px"><h1 data-vid="head0001">Checkout</h1>${
    button
      ? `<button data-vid="btn00001" style="position:absolute;left:120px;top:${top}px;width:200px;height:70px">Buy now</button>`
      : ""
  }</main>`;

/** Selects the frame on the board; retried because the camera animates after "Zoom to fit". */
async function selectFrame(page: Page, frame: Locator) {
  await expect(async () => {
    await page.getByRole("tab", { name: "Design", exact: true }).click({ timeout: 3000 });
    const now = await frame.boundingBox();
    if (!now) throw new Error("Missing frame geometry");
    await page.mouse.click(now.x + now.width / 2, now.y + now.height * 0.82);
    await expect(page.getByRole("region", { name: "Frame" })).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 20000 });
}

/** Creates a page, puts it on the board as a frame and seeds its HTML. */
async function seedFrame(page: Page, html: string) {
  const shell = page.getByRole("region", { name: "Project editor" });
  await shell.getByRole("button", { name: "New page", exact: true }).click();
  const name = shell.getByRole("textbox", { name: "Page name" });
  await name.fill("Checkout");
  await name.press("Enter");
  await shell
    .getByRole("button", { name: "Screen: Checkout", exact: true })
    .dragTo(shell.locator(".cv"), { targetPosition: { x: 80, y: 100 } });
  const frame = page.locator("[data-node-type=frame]");
  await expect(frame).toHaveCount(1);
  await shell.getByRole("button", { name: "Zoom to fit" }).click();
  await selectFrame(page, frame);
  await page.getByRole("tab", { name: "Code", exact: true }).click();
  await page.getByRole("tab", { name: "HTML", exact: true }).click();
  await paste(page, page.getByRole("complementary", { name: "Inspector" }), html);
  const content = frame.locator("iframe").contentFrame();
  await expect(content.getByRole("button", { name: "Buy now" })).toBeVisible();
  await page.getByRole("tab", { name: "Design", exact: true }).click();
  return { frame, content };
}

async function centerOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Missing geometry");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function mentionMessage(page: Page, email: string) {
  let found: { subject: string; text: string } | null = null;
  await expect
    .poll(
      async () => {
        const search = await page.request.get(`${MAIL_API}/search`, {
          params: { query: `to:${email}` },
        });
        const { messages } = (await search.json()) as {
          messages: { ID: string; Subject: string }[];
        };
        const hit = messages.find((m) => /mention/i.test(m.Subject));
        if (!hit) return false;
        const body = await page.request.get(`${MAIL_API}/message/${hit.ID}`);
        found = { subject: hit.Subject, text: ((await body.json()) as { Text: string }).Text };
        return true;
      },
      { message: "mention email arrives in Mailpit", timeout: 60000 },
    )
    .toBe(true);
  if (!found) throw new Error("No mention email");
  return found as { subject: string; text: string };
}

test("comments: mention, reply, reaction, resolve, layout follow and a removed element", async ({
  page,
  browser,
}) => {
  test.setTimeout(300000);
  const { owner, guest, guestContext, guestEmail, projectName } = await openTogether(
    page,
    browser,
    "comments",
  );
  try {
    const { content } = await seedFrame(owner, page_html(120));
    const pins = (client: Page) => client.locator(".cm-pin");
    const pinFor = (client: Page) => client.getByRole("button", { name: /^Open comment by/ });
    const composer = (client: Page, name: string) => client.getByRole("textbox", { name });

    await test.step(
      "Comment on a button inside a frame and mention the other user",
      async () => {
        await owner.keyboard.press("Escape");
        await owner.keyboard.press("c");
        const at = await centerOf(content.getByRole("button", { name: "Buy now" }));
        await owner.mouse.click(at.x, at.y);
        const field = composer(owner, "Add a comment… Use @ to mention");
        await field.fill("@");
        await owner
          .getByRole("listbox", { name: "Mention someone" })
          .getByRole("option", { name: /comments-guest/ })
          .click();
        await field.pressSequentially("please review this button");
        await owner.getByRole("button", { name: "Send", exact: true }).click();
        await expect(pins(owner)).toHaveCount(1);
        await owner.getByRole("button", { name: "Close", exact: true }).first().click();
        await owner.keyboard.press("Escape");
      },
      { timeout: 60000 },
    );

    await test.step(
      "The other user is notified in the app and by email",
      async () => {
        const mail = await mentionMessage(owner, guestEmail);
        expect(mail.text).toContain(projectName);
        // The panel loads its list when it opens, so reopen it until the notification is stored.
        await expect(async () => {
          await guest.getByRole("button", { name: /^Notifications/ }).click();
          await expect(guest.getByText(`Someone mentioned you in ${projectName}.`)).toBeVisible({
            timeout: 3000,
          });
        }).toPass({ timeout: 30000 });
        await guest.keyboard.press("Escape");
      },
      { timeout: 60000 },
    );

    await test.step(
      "Reply and react from the other user",
      async () => {
        await expect(pinFor(guest)).toHaveCount(1);
        await pinFor(guest).click();
        await expect(guest.getByText("please review this button")).toBeVisible();
        await composer(guest, "Reply… Use @ to mention").fill("Looks good to me");
        await guest.getByRole("button", { name: "Send", exact: true }).click();
        await expect(guest.getByText("Looks good to me")).toBeVisible();
        await guest.getByRole("button", { name: "Add reaction" }).first().click();
        await expect(async () => {
          await guest
            .getByRole("button", { name: "👍", exact: true })
            .click({ force: true, timeout: 2000 });
        }).toPass({ timeout: 15000 });
        await expect(guest.getByRole("button", { name: "👍 1" })).toBeVisible();
        await guest.getByRole("button", { name: "Close", exact: true }).first().click();
        await expect(pinFor(owner)).toContainText("2");
        // The pin toggles its thread: click again when the first click closed an open one.
        await expect(async () => {
          if (!(await owner.getByText("Looks good to me").isVisible())) await pinFor(owner).click();
          await expect(owner.getByText("Looks good to me")).toBeVisible({ timeout: 1500 });
        }).toPass({ timeout: 15000 });
        await expect(owner.getByRole("button", { name: "👍 1" })).toBeVisible();
      },
      { timeout: 60000 },
    );

    await test.step(
      "Resolve the thread and bring it back with show resolved",
      async () => {
        await owner.getByRole("button", { name: "Resolve", exact: true }).click();
        await expect(pins(owner)).toHaveCount(0);
        await expect(pins(guest)).toHaveCount(0);
        // The filter bar is part of comment mode.
        await owner.keyboard.press("c");
        await owner.getByRole("checkbox", { name: "Show resolved" }).check();
        await expect(pins(owner)).toHaveCount(1);
      },
      { timeout: 60000 },
    );

    await test.step(
      "The pin follows the element when the layout changes",
      async () => {
        const before = await pins(owner).boundingBox();
        const buttonBefore =
          (await content.getByRole("button", { name: "Buy now" }).boundingBox())?.y ?? 0;
        await owner
          .getByRole("button", { name: "Whiteboard tools" })
          .hover()
          .catch(() => undefined);
        await owner.keyboard.press("Escape");
        await owner.keyboard.press("v");
        await selectFrame(owner, owner.locator("[data-node-type=frame]"));
        await owner.getByRole("tab", { name: "Code", exact: true }).click();
        await owner.getByRole("tab", { name: "HTML", exact: true }).click();
        const buyNow = content.getByRole("button", { name: "Buy now" });
        // A paste made while the editor still switches documents is lost: repeat until it lands.
        await expect(async () => {
          await paste(
            owner,
            owner.getByRole("complementary", { name: "Inspector" }),
            page_html(320),
          );
          await expect
            .poll(async () => (await buyNow.boundingBox())?.y ?? 0, { timeout: 4000 })
            .toBeGreaterThan(buttonBefore + 40);
        }).toPass({ timeout: 40000 });
        await expect
          .poll(async () => (await pins(owner).boundingBox())?.y ?? 0, { message: "the pin moved" })
          .toBeGreaterThan((before?.y ?? 0) + 40);
      },
      { timeout: 60000 },
    );

    await test.step(
      "A removed element leaves the thread with a fallback label",
      async () => {
        await paste(
          owner,
          owner.getByRole("complementary", { name: "Inspector" }),
          page_html(320, false),
        );
        await expect(owner.locator(".cm-pin[aria-label*='Element no longer present']")).toHaveCount(
          1,
        );
      },
      { timeout: 60000 },
    );
  } finally {
    await guestContext.close();
  }
});

editorTest(
  "share link: a comment-only guest comments from the prototype viewer",
  async ({ page, browser, newProject }) => {
    editorTest.setTimeout(240000);
    await newProject("Shared");
    await seedFrame(page, page_html(120));
    const viewerContext = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1440, height: 900 },
    });
    try {
      await page.getByRole("button", { name: "Share", exact: true }).click();
      const links = page.getByRole("dialog", { name: /^Share / });
      await links.getByRole("button", { name: "New link" }).click();
      await links
        .getByRole("radiogroup", { name: "Permission", exact: true })
        .getByRole("radio", { name: "Comment" })
        .click();
      await links.getByRole("checkbox", { name: "Require sign-in to comment" }).uncheck();
      await links
        .getByRole("radiogroup", { name: "Starting screen" })
        .getByRole("radio", { name: "Prototype" })
        .click();
      await links.getByRole("button", { name: "Create link" }).click();
      const url = await links
        .getByRole("textbox", { name: "Copy before closing. This link is shown only once." })
        .inputValue();
      await links.getByRole("button", { name: "Close" }).first().click();

      const guest = await viewerContext.newPage();
      await guest.goto(url);
      await guest.getByRole("textbox", { name: "Your name" }).fill("Visitor");
      await guest.getByRole("button", { name: "Open shared project" }).click();
      await guest.getByRole("button", { name: "Comment", exact: true }).click();
      const surface = guest.getByRole("button", { name: "New comment", exact: true });
      const box = await surface.boundingBox();
      if (!box) throw new Error("Missing comment surface");
      await surface.click({ position: { x: box.width * 0.3, y: box.height * 0.14 } });
      await guest.getByRole("textbox").fill("Guest feedback on the button");
      await guest.getByRole("button", { name: "Send", exact: true }).click();
      await expect(guest.getByRole("button", { name: "Open comment by Visitor" })).toBeVisible();

      await page.keyboard.press("Escape");
      await page.keyboard.press("c");
      const pin = page.getByRole("button", { name: /^Open comment by Visitor/ });
      await expect(pin).toBeVisible({ timeout: 20000 });
      await pin.click();
      await expect(page.getByText("Guest feedback on the button")).toBeVisible();
    } finally {
      await viewerContext.close();
    }
  },
);
