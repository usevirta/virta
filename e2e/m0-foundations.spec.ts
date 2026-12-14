import { expect, test, type Locator, type Page } from "@playwright/test";
import postgres from "postgres";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US" });

const DATABASE_URL =
  process.env["DATABASE_URL"] ??
  `postgres://virta:virta@localhost:${process.env["POSTGRES_HOST_PORT"] ?? "5442"}/virta`;
const API_URL = `http://localhost:${process.env["API_PORT"] ?? "3101"}`;

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Work email" }).fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Check your inbox" })).toBeVisible();
  await page.goto(await magicLinkFor(page.request, email));
  await expect(page.getByRole("heading", { name: /^Welcome, / })).toBeVisible();
}

test("foundations: magic link, project, persistence, live sync, locale and viewer role", async ({
  page,
  browser,
}) => {
  const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const ownerEmail = `e2e-m0-owner-${run}@example.com`;
  const viewerEmail = `e2e-m0-viewer-${run}@example.com`;
  const boardName = `Home ${run}`;
  const sql = postgres(DATABASE_URL, { max: 1 });

  try {
    await test.step("sign in with a magic link read from the mail catcher", async () => {
      await signIn(page, ownerEmail);
    });

    await test.step("create a workspace and a project, then open it", async () => {
      await page.getByRole("button", { name: "Create workspace" }).click();
      await page.getByRole("textbox", { name: "Workspace name" }).fill(`Studio ${run}`);
      await page.getByRole("button", { name: "Create workspace" }).last().click();
      await expect(page).toHaveURL(/\/w\/studio-/);
      await page.getByRole("button", { name: "New project" }).first().click();
      await page.getByRole("textbox", { name: "Project name" }).fill("Checkout");
      await page.getByRole("button", { name: "Create project" }).click();
      await page.getByRole("link", { name: "Checkout" }).click();
      await expect(page).toHaveURL(/\/p\/[0-9a-f-]{36}\?board=.+/);
    });

    const url = new URL(page.url());
    const projectId = /\/p\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
    if (!projectId) throw new Error("No project id in the URL");
    const workspaceUrl = url.origin;

    const editor = page.getByRole("region", { name: "Project editor" });
    const boardRow = (scope: Locator, name: string) =>
      scope.getByRole("group", { name: "Boards" }).getByRole("button", { name, exact: true });
    await expect(boardRow(editor, "Board 1")).toBeVisible();
    await expect(editor.getByRole("status")).toHaveText("Saved");

    const second = await browser.newContext({ storageState: await page.context().storageState() });
    try {
      const peer = await second.newPage();
      await peer.goto(page.url());
      const peerEditor = peer.getByRole("region", { name: "Project editor" });
      await expect(boardRow(peerEditor, "Board 1")).toBeVisible();

      await test.step("rename the default board and see it live in a second context", async () => {
        await boardRow(editor, "Board 1").dblclick();
        await editor.getByRole("textbox", { name: "Board name" }).fill(boardName);
        await page.keyboard.press("Enter");
        await expect(editor.getByRole("status")).toHaveText("Saved");
        await expect(boardRow(peerEditor, boardName)).toBeVisible();
      });
    } finally {
      await second.close();
    }

    await test.step("the rename is stored in Postgres, not only in collab memory", async () => {
      // The Yjs update carries the string as UTF-8, so finding it in a stored doc_updates row
      // proves the collab server flushed it to the database.
      await expect
        .poll(
          async () => {
            const rows = await sql`
              select count(*)::int as n
              from doc_updates u
              join docs d on d.id = u.doc_id
              where d.owner_id = ${projectId}
                and position(convert_to(${boardName}, 'UTF8') in u.update) > 0`;
            return rows[0]?.["n"] as number;
          },
          { message: "rename flushed to doc_updates", timeout: 20_000 },
        )
        .toBeGreaterThan(0);
    });

    await test.step("the rename survives a reload", async () => {
      await page.reload();
      await expect(
        boardRow(page.getByRole("region", { name: "Project editor" }), boardName),
      ).toBeVisible();
    });

    await test.step("switch the language to Italian and back", async () => {
      await page.goto(workspaceUrl);
      await expect(page.getByRole("button", { name: "New project" }).first()).toBeVisible();
      await page.getByRole("combobox", { name: "Language" }).selectOption("it");
      await expect(page.getByRole("button", { name: "Nuovo progetto" }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "New project" })).toHaveCount(0);
      await page.getByRole("combobox", { name: "Lingua" }).selectOption("en");
      await expect(page.getByRole("button", { name: "New project" }).first()).toBeVisible();
    });

    await test.step("invite a second user as viewer", async () => {
      await page.getByRole("button", { name: "Members" }).click();
      const dialog = page.getByRole("dialog", { name: "Workspace members" });
      await dialog.getByRole("textbox", { name: "Email address to invite" }).fill(viewerEmail);
      await dialog
        .getByRole("combobox", { name: "Role for the new member" })
        .selectOption("viewer");
      await dialog.getByRole("button", { name: "Send invite" }).click();
      await expect(dialog.getByRole("combobox", { name: /^Role of e2e-m0-viewer/ })).toHaveValue(
        "viewer",
      );
    });

    const viewerContext = await browser.newContext();
    try {
      const viewer = await viewerContext.newPage();
      await test.step("the viewer signs in from the invite email and cannot create projects", async () => {
        await viewer.goto(await magicLinkFor(viewer.request, viewerEmail));
        await viewer.goto(workspaceUrl);
        await expect(viewer.getByRole("heading", { level: 2, name: "All projects" })).toBeVisible();
        await expect(viewer.getByRole("link", { name: "Checkout" })).toBeVisible();
        await expect(viewer.getByRole("button", { name: "New project" })).toHaveCount(0);
      });

      await test.step("the API refuses project creation for the viewer", async () => {
        const status = await viewer.evaluate(async (api) => {
          const list = await fetch(`${api}/workspaces`, { credentials: "include" });
          const [workspace] = (await list.json()) as { id: string }[];
          const response = await fetch(`${api}/workspaces/${workspace?.id}/projects`, {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "Sneaky" }),
          });
          return response.status;
        }, API_URL);
        expect(status).toBe(403);
      });
    } finally {
      await viewerContext.close();
    }
  } finally {
    await sql.end();
  }
});
