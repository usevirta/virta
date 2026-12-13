import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type WebSocketRoute,
} from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });

const API_URL = `http://localhost:${process.env["API_PORT"] ?? "3101"}`;
const COLLAB_PORT = process.env["COLLAB_PORT"] ?? "3102";

/** Cuts and restores the network of one browser: HTTP, and the collab sockets Chromium keeps. */
type Network = { goOffline: () => Promise<void>; goOnline: () => Promise<void> };

type Seat = {
  page: Page;
  context: BrowserContext;
  name: string;
  email: string;
  network?: Network;
};
type Room = {
  owner: Seat;
  seats: Record<string, Seat>;
  editorUrl: string;
  projectId: string;
  close: () => Promise<void>;
};

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(page.request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
}

const editorOf = (page: Page) => page.getByRole("region", { name: "Project editor" });

async function waitSaved(page: Page) {
  await expect(editorOf(page).getByRole("status").filter({ hasText: "Saved" })).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Routes the collab sockets of a page through the test, so the connection can be dropped and
 * refused on demand (emulated offline mode leaves established WebSockets open).
 */
async function routeCollab(page: Page): Promise<Network> {
  let offline = false;
  const open = new Set<WebSocketRoute>();
  await page.routeWebSocket(new RegExp(`^wss?://localhost:${COLLAB_PORT}/`), (route) => {
    if (offline) {
      void route.close();
      return;
    }
    const server = route.connectToServer();
    route.onMessage((message) => {
      server.send(message);
    });
    server.onMessage((message) => {
      route.send(message);
    });
    route.onClose(() => {
      open.delete(route);
      void server.close();
    });
    open.add(route);
  });
  return {
    goOffline: async () => {
      offline = true;
      await page.context().setOffline(true);
      await Promise.all([...open].map((route) => route.close()));
    },
    goOnline: async () => {
      offline = false;
      await page.context().setOffline(false);
    },
  };
}

/** An owner (workspace admin) with a project, and one signed-in browser per invited member. */
async function openRoom(
  page: Page,
  browser: Browser,
  label: string,
  members: Record<string, "editor" | "viewer">,
): Promise<Room> {
  const run = `${Date.now()}`;
  const ownerName = `e2e-${label}-owner-${run}`;
  await signIn(page, `${ownerName}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${label} ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/studio-/);
  await page.getByRole("button", { name: "Members" }).click();
  const dialog = page.getByRole("dialog", { name: "Workspace members" });
  const seats: Record<string, Seat> = {};
  for (const [key, role] of Object.entries(members)) {
    const name = `e2e-${label}-${key}-${run}`;
    await dialog
      .getByRole("textbox", { name: "Email address to invite" })
      .fill(`${name}@example.com`);
    await dialog.getByRole("combobox", { name: "Role for the new member" }).selectOption(role);
    await dialog.getByRole("button", { name: "Send invite" }).click();
    await expect(
      dialog.getByRole("combobox", { name: new RegExp(`^Role of ${name}`) }),
    ).toHaveValue(role);
    seats[key] = { page, context: page.context(), name, email: `${name}@example.com` };
  }
  await dialog.getByRole("button", { name: "Close" }).click();

  const projectName = `Review ${label} ${run}`;
  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill(projectName);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: projectName }).click();
  await waitSaved(page);
  const editorUrl = page.url();
  const projectId = /\/p\/([^/?#]+)/.exec(editorUrl)?.[1] ?? "";

  const contexts: BrowserContext[] = [];
  for (const [key, seat] of Object.entries(seats)) {
    const context = await browser.newContext({
      locale: "en-US",
      viewport: { width: 1440, height: 900 },
    });
    contexts.push(context);
    const other = await context.newPage();
    const network = await routeCollab(other);
    await other.goto(await magicLinkFor(other.request, seat.email));
    await other.goto(editorUrl);
    await waitSaved(other);
    seats[key] = { ...seat, page: other, context, network };
  }
  return {
    owner: { page, context: page.context(), name: ownerName, email: `${ownerName}@example.com` },
    seats,
    editorUrl,
    projectId,
    close: async () => {
      for (const context of contexts) await context.close();
    },
  };
}

/** The zoom shown once its animation has stopped. */
async function settledZoom(page: Page): Promise<string> {
  let previous = "";
  await expect
    .poll(
      async () => {
        const now = await zoomOf(page).innerText();
        const same = now === previous;
        previous = now;
        return same;
      },
      { intervals: [150] },
    )
    .toBe(true);
  return previous;
}

const zoomOf = (page: Page) => editorOf(page).getByRole("button", { name: "Zoom menu" }).first();

/** Creates a page, drops it on the board as a frame and returns the frame's node id. */
async function seedFrame(page: Page, name: string): Promise<string> {
  const shell = editorOf(page);
  await shell.getByRole("button", { name: "New page", exact: true }).click();
  const field = shell.getByRole("textbox", { name: "Page name" });
  await field.fill(name);
  await field.press("Enter");
  await shell
    .getByRole("button", { name: `Screen: ${name}`, exact: true })
    .dragTo(shell.locator(".cv"), { targetPosition: { x: 200, y: 160 } });
  const frame = page.locator("[data-node-type=frame]");
  await expect(frame).toHaveCount(1);
  await shell.getByRole("button", { name: "Zoom to fit" }).click();
  const id = (await frame.getAttribute("data-node-id")) ?? "";
  expect(id).not.toBe("");
  return id;
}

/** The selection layer takes the pointer. Double-click the center to enter edit mode. */
async function selectFrame(page: Page, frameId: string, clickCount = 1) {
  const node = page.locator(`[data-node-id="${frameId}"]`);
  let previous = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await node.boundingBox());
        const same = now === previous;
        previous = now;
        return same;
      },
      { intervals: [150] },
    )
    .toBe(true);
  const box = await node.boundingBox();
  if (!box) throw new Error("The frame is not on screen");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount });
}

/** Opens the "Request control" dialog from the lock banner (which may still be animating in). */
async function openRequestControl(page: Page, holder: Seat): Promise<Locator> {
  const dialog = page.getByRole("dialog", { name: "Request control" });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await page
        .getByRole("status")
        .filter({ hasText: `${holder.name} is editing · view only` })
        .getByRole("button", { name: "Request control" })
        .click({ timeout: 3000 });
    }
    await expect(dialog).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 20_000 });
  return dialog;
}

const heading = (page: Page, frameId: string, text: string) =>
  page.frameLocator(`[data-node-id="${frameId}"] iframe`).getByRole("heading", { name: text });

/**
 * Replaces the text of a code tab once this client may write to it (it holds the lock), through
 * the editor model: exact where select-all and the language services (completion, format on
 * type) are not.
 */
async function writeCode(page: Page, tab: "HTML" | "CSS" | "JS", text: string) {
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
  await page.evaluate(`(async () => {
    const { monaco } = await import("/src/editor/code/monaco-setup.ts");
    const root = document.querySelector("[data-testid=code-editor]");
    const instance = monaco.editor.getEditors().find((candidate) => root.contains(candidate.getDomNode()));
    if (!instance) throw new Error("The code editor is not mounted");
    instance.executeEdits("e2e", [{ range: instance.getModel().getFullModelRange(), text: ${JSON.stringify(text)} }]);
  })()`);
}

/** Calls the lock API from the page, with its session cookie. */
async function lockCall(
  page: Page,
  method: "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return page.evaluate(
    async ({ url, method, body }) => {
      const response = await fetch(url, {
        method,
        credentials: "include",
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, json: (await response.json()) as Record<string, unknown> };
    },
    { url: `${API_URL}${path}`, method, body },
  );
}

/** The collab source document of the first page, which names its lock. */
async function firstPageSourceId(page: Page): Promise<string> {
  const id = await page.evaluate<string>(`(() => {
    const { project } = window.__virtaDev;
    const [, entry] = Object.entries(project.doc.getMap("pages").toJSON())[0];
    return entry.sourceDocId;
  })()`);
  expect(typeof id).toBe("string");
  return id;
}

const avatars = (page: Page) => page.locator(".pr-avatars");

test("presence: avatars, named cursors, follow and spotlight", async ({ page, browser }) => {
  test.setTimeout(240_000);
  const room = await openRoom(page, browser, "presence", { editor: "editor", viewer: "viewer" });
  try {
    const { editor, viewer } = room.seats as Record<"editor" | "viewer", Seat>;
    const { owner } = room;

    await test.step("every client shows the others as avatars", async () => {
      for (const [seat, others] of [
        [owner, [editor, viewer]],
        [editor, [owner, viewer]],
        [viewer, [owner, editor]],
      ] as const) {
        for (const other of others) {
          await expect(avatars(seat.page).getByRole("img", { name: other.name })).toBeVisible({
            timeout: 30_000,
          });
        }
        await expect(
          avatars(seat.page).getByRole("img", { name: `${seat.name} (you)` }),
        ).toBeVisible();
      }
    });

    await test.step("a named cursor follows the pointer of another user on the same board", async () => {
      const canvas = await editor.page.locator(".cv").boundingBox();
      if (!canvas) throw new Error("The board is not on screen");
      await editor.page.mouse.move(canvas.x + 300, canvas.y + 300);
      await editor.page.mouse.move(canvas.x + 420, canvas.y + 360, { steps: 5 });
      for (const seat of [owner, viewer]) {
        await expect(
          seat.page.getByTestId("remote-cursor").filter({ hasText: editor.name }),
        ).toBeVisible({ timeout: 15_000 });
      }
      // The pointer leaving the board takes the cursor away.
      await editor.page.mouse.move(2, 2);
      await expect(
        owner.page.getByTestId("remote-cursor").filter({ hasText: editor.name }),
      ).toBeHidden({ timeout: 15_000 });
    });

    await test.step("following an avatar mirrors their viewport until the user moves the camera", async () => {
      await avatars(owner.page).getByRole("button", { name: editor.name }).click();
      await owner.page.getByRole("button", { name: `Follow ${editor.name}` }).click();
      await owner.page
        .getByRole("dialog", { name: "People & spotlight" })
        .getByRole("button", { name: "Close" })
        .click();
      const banner = owner.page.getByRole("status").filter({ hasText: `Following ${editor.name}` });
      await expect(banner).toBeVisible();

      const before = await zoomOf(editor.page).innerText();
      await editorOf(editor.page).getByRole("button", { name: "Zoom in" }).click();
      await expect.poll(() => zoomOf(editor.page).innerText()).not.toBe(before);
      const zoomed = await settledZoom(editor.page);
      await expect.poll(() => zoomOf(owner.page).innerText(), { timeout: 15_000 }).toBe(zoomed);

      // Zooming out by hand is the user taking the camera back.
      await editorOf(owner.page).getByRole("button", { name: "Zoom out" }).click();
      await expect(banner).toBeHidden();

      // The banner can also be dismissed.
      await avatars(owner.page).getByRole("button", { name: editor.name }).click();
      await owner.page.getByRole("button", { name: `Follow ${editor.name}` }).click();
      await owner.page
        .getByRole("dialog", { name: "People & spotlight" })
        .getByRole("button", { name: "Close" })
        .click();
      await expect(banner).toBeVisible();
      await banner.getByRole("button", { name: "Stop" }).click();
      await expect(banner).toBeHidden();
    });

    await test.step("spotlight makes everyone follow the presenter, and each can stop", async () => {
      await avatars(editor.page)
        .getByRole("button", { name: `${editor.name} (you)` })
        .click();
      await editor.page.getByRole("button", { name: "Start spotlight" }).click();
      await editor.page
        .getByRole("dialog", { name: "People & spotlight" })
        .getByRole("button", { name: "Close" })
        .click();
      const chip = editor.page
        .getByRole("status")
        .filter({ hasText: "Spotlight on: everyone sees your view" });
      await expect(chip).toBeVisible();
      for (const seat of [owner, viewer]) {
        await expect(
          seat.page.getByRole("status").filter({ hasText: `${editor.name} is presenting` }),
        ).toBeVisible({ timeout: 15_000 });
      }

      await editorOf(editor.page).getByRole("button", { name: "Zoom out" }).click();
      const presented = await settledZoom(editor.page);
      await expect.poll(() => zoomOf(viewer.page).innerText(), { timeout: 15_000 }).toBe(presented);

      // One follower leaves; the other keeps following.
      await owner.page
        .getByRole("status")
        .filter({ hasText: `${editor.name} is presenting` })
        .getByRole("button", { name: "Stop" })
        .click();
      await expect(
        owner.page.getByRole("status").filter({ hasText: "is presenting" }),
      ).toBeHidden();
      await expect(
        viewer.page.getByRole("status").filter({ hasText: `${editor.name} is presenting` }),
      ).toBeVisible();

      await chip.getByRole("button", { name: "Stop" }).click();
      await expect(chip).toBeHidden();
      await expect(viewer.page.getByRole("status").filter({ hasText: "is presenting" })).toBeHidden(
        { timeout: 15_000 },
      );
    });
  } finally {
    await room.close();
  }
});

test("page lock: banner, request control, grant, force release and expiry", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const room = await openRoom(page, browser, "lock", { editor: "editor" });
  try {
    const { editor } = room.seats as Record<"editor", Seat>;
    const { owner } = room;
    const frameId = await seedFrame(owner.page, "Pricing");
    await expect(editor.page.locator(`[data-node-id="${frameId}"]`)).toBeVisible({
      timeout: 30_000,
    });
    await editorOf(editor.page).getByRole("button", { name: "Zoom to fit" }).click();
    const banner = (seat: Seat, holder: Seat) =>
      seat.page.getByRole("status").filter({ hasText: `${holder.name} is editing · view only` });

    await test.step("the frame label shows the owner's lock while the editor stays on the board", async () => {
      const label = editor.page.locator(`[data-node-id="${frameId}"] .nd-flabel`);
      const badge = label.getByRole("img", { name: `${owner.name} holds the lock`, exact: true });
      const editing = owner.page.getByRole("status").filter({ hasText: "Editing Pricing" });
      await expect(label).toBeVisible();
      await expect(label).toContainText("Pricing");
      await expect(badge).toHaveCount(0);

      await selectFrame(owner.page, frameId, 2);
      await expect(editing).toBeVisible();
      await expect(badge).toBeVisible({ timeout: 5_000 });

      await editing.getByRole("button", { name: "Done", exact: true }).click();
      await expect(editing).toBeHidden();
      await expect(badge).toHaveCount(0, { timeout: 5_000 });
      await expect(label).toBeVisible();
    });

    await test.step("the admin edits a page: others see it live under a view only banner", async () => {
      await selectFrame(owner.page, frameId);
      await writeCode(owner.page, "HTML", "<main><h1>Owner draft</h1></main>");
      await expect(heading(editor.page, frameId, "Owner draft")).toBeVisible({ timeout: 15_000 });
      await selectFrame(editor.page, frameId);
      await expect(banner(editor, owner)).toBeVisible({ timeout: 15_000 });
      await editor.page.getByRole("tab", { name: "Code", exact: true }).click();
      await expect(editor.page.getByText("Read only", { exact: true })).toBeVisible({
        timeout: 15_000,
      });
    });

    await test.step("the editor requests control and the holder grants it", async () => {
      const dialog = await openRequestControl(editor.page, owner);
      // Only admins are offered a force release.
      await expect(dialog.getByRole("button", { name: /Force release/ })).toHaveCount(0);
      await dialog.getByRole("textbox", { name: "Message (optional)" }).fill("Fix the title");
      await dialog.getByRole("button", { name: "Send request" }).click();
      await expect(dialog.getByText(`Request sent to ${owner.name}`)).toBeVisible();

      const prompt = owner.page.getByRole("alertdialog", { name: "Control request" });
      await expect(prompt).toContainText(`${editor.name} asks for control of Pricing`);
      await expect(prompt).toContainText("Fix the title");
      await prompt.getByRole("button", { name: "Grant" }).click();

      await expect(dialog.getByText("You now hold the lock on Pricing")).toBeVisible({
        timeout: 15_000,
      });
      await dialog.getByRole("button", { name: "Start editing" }).click();
      await expect(
        editor.page.getByRole("status").filter({ hasText: "Editing Pricing" }),
      ).toBeVisible();
    });

    await test.step("the new holder edits and the previous one sees it, read only", async () => {
      await writeCode(editor.page, "HTML", "<main><h1>Editor took over</h1></main>");
      await expect(heading(owner.page, frameId, "Editor took over")).toBeVisible({
        timeout: 15_000,
      });
      await expect(banner(owner, editor)).toBeVisible({ timeout: 15_000 });
      await expect(owner.page.getByText("Read only", { exact: true })).toBeVisible();
    });

    await test.step("an admin force releases the lock of another user", async () => {
      const dialog = await openRequestControl(owner.page, editor);
      await dialog.getByRole("button", { name: /Force release/ }).click();
      await dialog.getByRole("button", { name: "Release now" }).click();
      await expect(dialog.getByText("Nobody holds this page")).toBeVisible();
      await expect(editor.page.getByText(`${owner.name} force released your lock`)).toBeVisible({
        timeout: 15_000,
      });
      await dialog.getByRole("button", { name: "Take control" }).click();
      await expect(
        owner.page.getByRole("status").filter({ hasText: "Editing Pricing" }),
      ).toBeVisible();
      await writeCode(owner.page, "HTML", "<main><h1>Owner again</h1></main>");
      await expect(heading(editor.page, frameId, "Owner again")).toBeVisible({ timeout: 15_000 });
      await expect(banner(editor, owner)).toBeVisible({ timeout: 15_000 });
    });
  } finally {
    await room.close();
  }
});

test("page lock: a lock without heartbeats expires after its TTL", async ({ page, browser }) => {
  // The API of the test environment runs with LOCK_TTL_SECONDS=30 (playwright.config.ts).
  test.setTimeout(240_000);
  const room = await openRoom(page, browser, "expiry", { editor: "editor" });
  try {
    const { editor } = room.seats as Record<"editor", Seat>;
    const { owner } = room;
    const frameId = await seedFrame(owner.page, "Pricing");
    await expect(editor.page.locator(`[data-node-id="${frameId}"]`)).toBeVisible({
      timeout: 30_000,
    });
    const sourceId = await firstPageSourceId(owner.page);
    const path = `/projects/${room.projectId}/locks/${sourceId}`;

    await test.step("a holder that never sends a heartbeat keeps the page locked at first", async () => {
      const taken = await lockCall(editor.page, "POST", path);
      expect(taken.status).toBe(200);
      const refused = await lockCall(owner.page, "POST", path);
      expect(refused.status).toBe(423);
      await selectFrame(owner.page, frameId);
      await expect(
        owner.page.getByRole("status").filter({ hasText: `${editor.name} is editing · view only` }),
      ).toBeVisible({ timeout: 15_000 });
    });

    await test.step("after the TTL the lock is gone and someone else can take it", async () => {
      await expect
        .poll(async () => (await lockCall(owner.page, "POST", path)).status, {
          timeout: 90_000,
          intervals: [2_000],
        })
        .toBe(200);
      await expect(
        owner.page.getByRole("status").filter({ hasText: "is editing · view only" }),
      ).toBeHidden({ timeout: 30_000 });
    });
  } finally {
    await room.close();
  }
});

/** A button of the editor shell by its exact name. */
const control = (page: Page, name: string): Locator =>
  editorOf(page).getByRole("button", { name, exact: true });

test("roles: a comment guest and a restricted editor only read", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const room = await openRoom(page, browser, "roles", { editor: "editor" });
  const guestName = `e2e-roles-guest-${Date.now()}`;
  const guestEmail = `${guestName}@example.com`;
  const guestContext = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });
  try {
    const { editor } = room.seats as Record<"editor", Seat>;
    const { owner } = room;
    const frameId = await seedFrame(owner.page, "Pricing");
    await expect(editor.page.locator(`[data-node-id="${frameId}"]`)).toBeVisible({
      timeout: 30_000,
    });
    const sourceId = await firstPageSourceId(owner.page);
    const lockPath = `/projects/${room.projectId}/locks/${sourceId}`;
    const share = () => owner.page.getByRole("dialog", { name: /^Share / });

    await test.step("the editor can take the page lock before any restriction", async () => {
      expect((await lockCall(editor.page, "POST", lockPath)).status).toBe(200);
      const released = await lockCall(editor.page, "DELETE", lockPath, {
        token: (await lockCall(editor.page, "POST", lockPath)).json["token"],
      });
      expect(released.status).toBeLessThan(300);
    });

    const guest = await guestContext.newPage();
    await test.step("an admin invites a guest with the comment permission", async () => {
      await owner.page.getByRole("button", { name: "Share", exact: true }).click();
      await share().getByRole("textbox", { name: "Guest email address" }).fill(guestEmail);
      await share()
        .getByRole("combobox", { name: "Permission for the new guest" })
        .selectOption({ label: "Comment" });
      await share().getByRole("button", { name: "Invite", exact: true }).click();
      await expect(share().getByRole("combobox", { name: /^Permission of / })).toHaveValue(
        "comment",
      );
    });

    await test.step("the guest sees the board but can neither edit it nor take a page lock", async () => {
      await signIn(guest, guestEmail);
      await guest.goto(room.editorUrl);
      await waitSaved(guest);
      await expect(guest.locator(`[data-node-id="${frameId}"]`)).toBeVisible({ timeout: 30_000 });
      await expect(control(guest, "New page")).toBeDisabled();
      await expect(control(guest, "New board")).toBeDisabled();
      await expect(guest.getByRole("button", { name: "Comment", exact: true })).toBeEnabled();
      await selectFrame(guest, frameId);
      await guest.getByRole("tab", { name: "Code", exact: true }).click();
      await expect(guest.getByText("Read only", { exact: true })).toBeVisible({ timeout: 15_000 });
      const denied = await lockCall(guest, "POST", lockPath);
      expect(denied.status).toBe(403);
      // The workspace is not theirs to see.
      const workspaces = await guest.evaluate(async (api) => {
        const response = await fetch(`${api}/workspaces`, { credentials: "include" });
        return (await response.json()) as unknown[];
      }, API_URL);
      expect(workspaces).toHaveLength(0);
    });

    await test.step("an admin restricts the editor to viewer on this project only", async () => {
      await share()
        .getByRole("combobox", { name: new RegExp(`^Access of ${editor.name}`) })
        .selectOption({ label: "Viewer" });
      await expect(owner.page.getByText(`${editor.name} is limited to Viewer`)).toBeVisible();
      await editor.page.reload();
      await waitSaved(editor.page);
      await expect(control(editor.page, "New page")).toBeDisabled();
      expect((await lockCall(editor.page, "POST", lockPath)).status).toBe(403);
    });

    await test.step("a restriction can only lower a role: raising it is a validation error", async () => {
      const me = await editor.page.evaluate(async (api) => {
        const response = await fetch(`${api}/auth/me`, { credentials: "include" });
        return ((await response.json()) as { id: string }).id;
      }, API_URL);
      const raised = await owner.page.evaluate(
        async ({ api, project, user }) => {
          const response = await fetch(`${api}/projects/${project}/overrides/${user}`, {
            method: "PUT",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ role: "editor" }),
          });
          return { status: response.status, text: await response.text() };
        },
        { api: API_URL, project: room.projectId, user: me },
      );
      expect(raised.status).toBe(400);
      expect(raised.text).toContain("override_not_lower");
    });

    await test.step("lifting the restriction gives the editor their role back", async () => {
      await share()
        .getByRole("combobox", { name: new RegExp(`^Access of ${editor.name}`) })
        .selectOption({ label: "Editor" });
      await expect(owner.page.getByText(`Restriction removed for ${editor.name}`)).toBeVisible();
      await editor.page.reload();
      await waitSaved(editor.page);
      await expect(control(editor.page, "New page")).toBeEnabled();
      expect((await lockCall(editor.page, "POST", lockPath)).status).toBe(200);
    });
  } finally {
    await guestContext.close();
    await room.close();
  }
});

test("offline: board edits merge and an offline page edit becomes a branch to choose", async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const room = await openRoom(page, browser, "offline", { editor: "editor" });
  try {
    const { editor } = room.seats as Record<"editor", Seat>;
    const { owner } = room;
    const frameId = await seedFrame(owner.page, "Pricing");
    await expect(editor.page.locator(`[data-node-id="${frameId}"]`)).toBeVisible({
      timeout: 30_000,
    });
    await editorOf(editor.page).getByRole("button", { name: "Zoom to fit" }).click();
    const shapes = (seat: Seat) => seat.page.locator("[data-node-type=shape]");
    const status = (seat: Seat, text: string) =>
      editorOf(seat.page).getByRole("status").filter({ hasText: text });

    await test.step("the editor holds the page lock and writes the first version", async () => {
      await selectFrame(editor.page, frameId);
      await writeCode(editor.page, "HTML", "<main><h1>Online version</h1></main>");
      await expect(heading(owner.page, frameId, "Online version")).toBeVisible({ timeout: 15_000 });
    });

    await test.step("offline, the editor draws on the board and edits the page", async () => {
      await editor.network?.goOffline();
      await expect(status(editor, "Offline")).toBeVisible({ timeout: 30_000 });
      // Clear the selection (and take the keyboard from the code editor), then make room.
      const canvas = await editor.page.locator(".cv").boundingBox();
      if (!canvas) throw new Error("The board is not on screen");
      await editor.page.mouse.click(canvas.x + 20, canvas.y + 20);
      const out = editorOf(editor.page).getByRole("button", { name: "Zoom out" });
      await out.click();
      await out.click();
      await settledZoom(editor.page);
      await editor.page.keyboard.press("r");
      await editor.page.mouse.move(canvas.x + 30, canvas.y + 30);
      await editor.page.mouse.down();
      await editor.page.mouse.move(canvas.x + 90, canvas.y + 70, { steps: 6 });
      await editor.page.mouse.up();
      await expect(shapes(editor)).toHaveCount(1);
      await selectFrame(editor.page, frameId);
      await writeCode(editor.page, "HTML", "<main><h1>Offline version</h1></main>");
      await expect(heading(editor.page, frameId, "Offline version")).toBeVisible({
        timeout: 15_000,
      });
      // Nothing of it reached the server or the other client.
      await expect(shapes(owner)).toHaveCount(0);
      await expect(heading(owner.page, frameId, "Online version")).toBeVisible();
    });

    await test.step("meanwhile an admin takes the page lock and writes another version", async () => {
      await selectFrame(owner.page, frameId);
      const dialog = await openRequestControl(owner.page, editor);
      await dialog.getByRole("button", { name: /Force release/ }).click();
      await dialog.getByRole("button", { name: "Release now" }).click();
      await dialog.getByRole("button", { name: "Take control" }).click();
      await expect(status(owner, "Editing Pricing")).toBeVisible();
      await writeCode(owner.page, "HTML", "<main><h1>Admin version</h1></main>");
      await expect(heading(owner.page, frameId, "Admin version")).toBeVisible({ timeout: 15_000 });
    });

    await test.step("back online the board merges and the page offers the branch chooser", async () => {
      await editor.network?.goOnline();
      await expect(shapes(owner)).toHaveCount(1, { timeout: 60_000 });
      const chooser = editor.page.getByRole("dialog", { name: "Offline changes" });
      await expect(chooser).toBeVisible({ timeout: 60_000 });
      await expect(chooser.getByText("Your offline version")).toBeVisible();
      await expect(chooser.getByText("Server version")).toBeVisible();
      // Deciding later leaves the choice pending behind the sync chip.
      await chooser.getByRole("button", { name: "Decide later" }).click();
      await expect(chooser).toBeHidden();
      const pending = status(editor, "Alternative version available");
      await expect(pending).toBeVisible();
      await pending.click();
      await editor.page.getByRole("menuitem", { name: /Resolve/ }).click();
      await expect(chooser).toBeVisible();
      // The offline text never reached the shared page.
      await expect(heading(owner.page, frameId, "Admin version")).toBeVisible();
      await expect(heading(owner.page, frameId, "Offline version")).toHaveCount(0);

      await chooser.getByRole("button", { name: /Keep theirs/ }).click();
      await chooser.getByRole("button", { name: "Apply", exact: true }).click();
      await expect(chooser.getByText("Conflict resolved")).toBeVisible();
      await chooser.getByRole("button", { name: "Close" }).last().click();
      await expect(heading(editor.page, frameId, "Admin version")).toBeVisible({ timeout: 15_000 });
      await expect(pending).toHaveCount(0);
    });
  } finally {
    await room.close();
  }
});
