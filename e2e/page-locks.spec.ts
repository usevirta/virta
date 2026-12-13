import { expect, test, type Page } from "@playwright/test";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 } });

const API_URL = `http://localhost:${process.env["API_PORT"] ?? "3101"}`;
const COLLAB_URL = `ws://localhost:${process.env["COLLAB_PORT"] ?? "3102"}`;

async function signIn(page: Page, request: Parameters<typeof magicLinkFor>[0], email: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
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

/**
 * Opens a page source subdocument in the page with the app's own collab client (dev server
 * module graph), outside React, so the test can write to it as a client would. Source text: the
 * app's types and the DOM are not visible here.
 */
async function openSource(page: Page, rootDocId: string, sourceDocId: string): Promise<void> {
  await page.evaluate(`(async () => {
    const { createCollabConnection } = await import("/src/collab/provider.ts");
    const connection = createCollabConnection(${JSON.stringify(COLLAB_URL)}, ${JSON.stringify(rootDocId)});
    const source = connection.openSubdoc(${JSON.stringify(sourceDocId)});
    window.__lockTest = { connection, source };
    await new Promise((resolve) => {
      const check = () => (source.getSnapshot().status === "synced" ? resolve() : setTimeout(check, 20));
      check();
    });
  })()`);
}

type SourceState = {
  readOnly: boolean;
  rejected: boolean;
  pendingLocal: boolean;
  status: string;
  html: string;
};

async function sourceState(page: Page): Promise<SourceState> {
  return page.evaluate<SourceState>(`(() => {
    const { source } = window.__lockTest;
    const { readOnly, rejected, pendingLocal, status } = source.getSnapshot();
    return { readOnly, rejected, pendingLocal, status, html: source.doc.getText("html").toJSON() };
  })()`);
}

async function writeSource(page: Page, html: string): Promise<void> {
  await page.evaluate(
    `window.__lockTest.source.doc.getText("html").insert(0, ${JSON.stringify(html)})`,
  );
}

test("a page lock shows the holder to others and keeps their writes out", async ({
  page,
  request,
  browser,
}) => {
  // Two users, real lock API and collab server, and indicator polling.
  test.setTimeout(120_000);
  const run = Date.now();
  const holderName = `e2e-locks-a-${run}`;
  const otherEmail = `e2e-locks-b-${run}@example.com`;
  await signIn(page, request, `${holderName}@example.com`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${run}`);
  await page.getByRole("button", { name: "Create workspace" }).last().click();
  await expect(page).toHaveURL(/\/w\/studio-/);

  await page.getByRole("button", { name: "Members" }).click();
  const members = page.getByRole("dialog", { name: "Workspace members" });
  await members.getByRole("textbox", { name: "Email address to invite" }).fill(otherEmail);
  await members.getByRole("combobox", { name: "Role for the new member" }).selectOption("editor");
  await members.getByRole("button", { name: "Send invite" }).click();
  await expect(members.getByRole("combobox", { name: /^Role of e2e-locks-b/ })).toHaveValue(
    "editor",
  );
  await members.getByRole("button", { name: "Close" }).click();

  await page.getByRole("button", { name: "New project" }).first().click();
  await page.getByRole("textbox", { name: "Project name" }).fill("Checkout");
  await page.getByRole("button", { name: "Create project" }).click();
  await page.getByRole("link", { name: "Checkout" }).click();
  const editor = page.getByRole("region", { name: "Project editor" });
  await expect(editor.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const projectId = /\/p\/([^/?#]+)/.exec(page.url())?.[1] ?? "";

  await editor.getByRole("button", { name: "New page", exact: true }).click();
  const name = editor.getByRole("textbox", { name: "Page name" });
  await name.fill("Pricing");
  await name.press("Enter");
  await expect(editor.getByRole("button", { name: "Screen: Pricing", exact: true })).toBeVisible();

  // A frame showing the page (frame creation from the UI comes with M1-22).
  const sourceDocId = await page.evaluate(`(async () => {
    const { ops } = window.__virtaDev;
    const project = window.__virtaDev.project;
    const boardId = Object.keys(project.doc.getMap("boards").toJSON())[0];
    const [pageId, page] = Object.entries(project.doc.getMap("pages").toJSON())[0];
    ops.createNode(project, boardId, {
      id: "frame0000001", type: "frame", name: "Pricing", x: 0, y: 0, w: 480, h: 320,
      rotation: 0, locked: false, pageId, snapshotId: null,
      viewport: { width: 480, height: 320 }, clip: true,
    });
    return page.sourceDocId;
  })()`);
  expect(typeof sourceDocId).toBe("string");
  const rootDocId = await page.evaluate(
    async ({ api, id }) => {
      const response = await fetch(`${api}/projects/${id}`, { credentials: "include" });
      return ((await response.json()) as { rootDocId: string }).rootDocId;
    },
    { api: API_URL, id: projectId },
  );
  const lockPath = `/projects/${projectId}/locks/${String(sourceDocId)}`;

  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await other.goto(await magicLinkFor(other.request, otherEmail));
    await other.goto(page.url());
    const frame = other.locator("[data-node-id=frame0000001]");
    await expect(frame).toContainText("Pricing");
    const badge = other.getByRole("img", { name: `${holderName} holds the lock` });
    await expect(badge).toHaveCount(0);

    await test.step("the holder's source connection becomes writable when it takes the lock", async () => {
      await openSource(page, rootDocId, String(sourceDocId));
      expect(await sourceState(page)).toMatchObject({ readOnly: true, rejected: false });
      const acquired = await lockCall(page, "POST", lockPath);
      expect(acquired.status).toBe(200);
      await expect.poll(async () => (await sourceState(page)).readOnly).toBe(false);
      await writeSource(page, "<p>holder</p>");
      await expect.poll(async () => (await sourceState(page)).status).toBe("synced");

      // The other user cannot take it: 423 with the holder's name.
      const refused = await lockCall(other, "POST", lockPath);
      expect(refused.status).toBe(423);
      expect(refused.json).toMatchObject({
        error: { code: "locked", details: { holder: holderName } },
      });

      await test.step("others see the holder on the frame and on the focused page", async () => {
        await expect(badge).toBeVisible({ timeout: 15_000 });
        await expect(badge).toContainText(holderName);
        // The selection layer above the nodes takes the pointer: click where the frame is.
        const box = await frame.boundingBox();
        if (!box) throw new Error("The frame is not on screen");
        await other.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(
          other.getByRole("status").filter({ hasText: "is editing · view only" }),
        ).toContainText(holderName);
      });

      await test.step("writes from someone without the lock stay local and never reach the server", async () => {
        await openSource(other, rootDocId, String(sourceDocId));
        expect(await sourceState(other)).toMatchObject({ readOnly: true, html: "<p>holder</p>" });
        await writeSource(other, "<p>intruder</p>");
        // The replica does not send them: they stay a local draft (a branch to resolve later).
        await expect.poll(async () => (await sourceState(other)).pendingLocal).toBe(true);
        expect(await sourceState(other)).toMatchObject({ readOnly: true, rejected: false });
        await writeSource(page, "<p>more</p>");
        await expect.poll(async () => (await sourceState(page)).status).toBe("synced");
        expect((await sourceState(page)).html).not.toContain("intruder");
      });

      await lockCall(page, "DELETE", lockPath, { token: acquired.json["token"] });
      await expect(badge).toHaveCount(0, { timeout: 15_000 });
      await expect.poll(async () => (await sourceState(page)).readOnly).toBe(true);
    });
  } finally {
    await otherContext.close();
  }
});
