import { createServer, type Server } from "node:http";
import { expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import { unzipSync } from "fflate";
import { test } from "./helpers/editor";
import { fakeGithub } from "./helpers/fake-github";
import { API_URL, callTool, callToolPersisted, connectAgent, type Agent } from "./helpers/mcp";

type Files = Record<string, Uint8Array>;
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const BRAND = "rgb(10, 122, 92)";
const THEME = "@theme { --color-brand: #0a7a5c; --spacing-gap: 12px; }";
const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#0a7a5c"/></svg>`;

type Fixture = {
  projectId: string;
  boardId: string;
  home: { pageId: string; frameId: string };
  detail: { pageId: string; frameId: string };
};

/** A project with pages, a component, Tailwind tokens, an aliased asset, a flow, a snapshot and an email. */
async function buildFixture(client: Agent, projectId: string): Promise<Fixture> {
  const project = await callTool<{ boards: { id: string }[] }>(client, "project.get", {
    projectId,
  });
  const boardId = project.boards[0]!.id;
  await callTool(client, "tokens.import", {
    projectId,
    format: "tailwind",
    mode: "merge",
    content: THEME,
  });
  await callTool(client, "import.add", { projectId, kind: "tailwind", css: THEME, version: "4" });
  const asset = await callTool<{ assetId: string }>(client, "asset.upload", {
    projectId,
    name: "logo.svg",
    kind: "image",
    mime: "image/svg+xml",
    data: { type: "base64", value: Buffer.from(LOGO).toString("base64") },
  });
  // The worker sanitizes the SVG before it can be exported.
  await expect
    .poll(
      async () =>
        (
          await callTool<{ status: string }>(client, "asset.get", {
            projectId,
            assetId: asset.assetId,
          })
        ).status,
      { message: "the logo is sanitized", timeout: 30_000 },
    )
    .toBe("ready");
  await callTool(client, "asset.alias", {
    projectId,
    op: "set",
    alias: "logo",
    assetId: asset.assetId,
  });
  await callTool(client, "component.create", {
    projectId,
    tag: "app-card",
    name: "App card",
    sources: {
      template: `<article class="card"><slot></slot></article>`,
      css: `.card{border:1px solid var(--color-brand);padding:8px}`,
    },
  });
  const home = await callTool<{ pageId: string; frameId: string }>(client, "page.create", {
    projectId,
    name: "Home",
    frame: { boardId, x: 0, y: 0 },
    sources: {
      html: `<main class="bg-brand p-6"><h1>Home</h1><img id="logo" alt="Logo" src="asset://@logo" width="40" height="40"><app-card><p>Card body</p></app-card><button id="open">Open detail</button><button id="toggle">Toggle</button><p id="state">idle</p></main>`,
      css: `h1{color:var(--color-brand)}`,
      js: `document.documentElement.dataset.ready = "yes"; document.addEventListener("click", (event) => { if (event.target.closest("#toggle")) document.getElementById("state").textContent = "toggled"; });`,
    },
  });
  const detail = await callTool<{ pageId: string; frameId: string }>(client, "page.create", {
    projectId,
    name: "Detail",
    frame: { boardId, x: 1600, y: 0 },
    sources: { html: `<main><h1>Detail</h1></main>` },
  });
  await callTool(client, "page.create", {
    projectId,
    name: "Welcome mail",
    kind: "email",
    frame: { boardId, x: 3200, y: 0 },
    sources: {
      html: `<table><tr><td class="note"><p>Hello email</p><img alt="Logo" src="asset://@logo" width="40" height="40"></td></tr></table>`,
      css: `.note{color:#0a7a5c;padding:8px}`,
      js: `document.title = "scripted"`,
    },
  });
  const source = await callTool<{ html: string }>(client, "page.get", {
    projectId,
    pageId: home.pageId,
  });
  const vidOf = (id: string) => {
    const tag = new RegExp(`<[^>]*id="${id}"[^>]*>`).exec(source.html)?.[0] ?? "";
    const vid = /data-vid="([0-9a-z]{8})"/.exec(tag)?.[1];
    if (!vid) throw new Error(`Missing vid for #${id}`);
    return vid;
  };
  await callTool(client, "flow.create", {
    projectId,
    boardId,
    flow: {
      from: { frameId: home.frameId, vid: vidOf("open") },
      trigger: "click",
      to: { frameId: detail.frameId },
    },
  });
  await callTool(client, "startingPoint.update", {
    projectId,
    boardId,
    op: "create",
    frameId: home.frameId,
    name: "Main",
  });
  await callToolPersisted(client, "snapshot.create", {
    projectId,
    pageId: home.pageId,
    name: "Toggled",
    actions: [{ t: "click", target: { vid: vidOf("toggle") } }],
  });
  return { projectId, boardId, home, detail };
}

async function waitForExport(request: APIRequestContext, projectId: string, id: string) {
  let url = "";
  await expect
    .poll(
      async () => {
        const response = await request.get(`${API_URL}/projects/${projectId}/exports/${id}`);
        const body = (await response.json()) as { status: string; url: string | null; log: string };
        if (body.status === "failed") throw new Error(`Export failed: ${body.log}`);
        url = body.url ?? "";
        return body.status;
      },
      { message: "the export finishes", timeout: 90_000 },
    )
    .toBe("succeeded");
  return unzipSync(new Uint8Array(await (await request.get(url)).body())) as Files;
}

async function exportProfile(
  request: APIRequestContext,
  projectId: string,
  profile: "static" | "vite" | "agent",
  options: Record<string, unknown> = {},
) {
  const created = await request.post(`${API_URL}/projects/${projectId}/exports`, {
    data: { profile, target: "download", versionId: null, options },
  });
  expect(created.status()).toBe(202);
  return waitForExport(request, projectId, ((await created.json()) as { id: string }).id);
}

/**
 * Serves an exported tree over HTTP. `public/` is served from the root like Vite does, so the
 * Vite and agent profiles resolve `/assets/...` references.
 */
async function serve(files: Files) {
  const types: Record<string, string> = {
    html: "text/html; charset=utf-8",
    css: "text/css",
    js: "text/javascript",
    svg: "image/svg+xml",
  };
  const server: Server = createServer((req, res) => {
    const path =
      decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname.slice(1)) ||
      "index.html";
    const body = files[path] ?? files[`public/${path}`];
    if (!body) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, { "content-type": types[path.split(".").at(-1) ?? ""] ?? "text/plain" })
      .end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing HTTP address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** Opens exported pages and records everything that leaves the static origin (it is blocked). */
async function watch(context: BrowserContext, page: Page, origin: string) {
  const foreign: string[] = [];
  const broken: string[] = [];
  await context.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(origin + "/")) return route.continue();
    foreign.push(url);
    return route.abort();
  });
  page.on("pageerror", (error) => broken.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) broken.push(`${response.status()} ${response.url()}`);
  });
  return { foreign, broken };
}

test.describe("M13 export and Git", () => {
  test.use({ locale: "en-US", viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });

  test("exports every profile and renders the output without reaching Virta", async ({
    page,
    browser,
    newProject,
  }) => {
    test.setTimeout(300_000);
    await newProject("Export");
    const projectId = /\/p\/([0-9a-f-]{36})/.exec(page.url())![1]!;
    const { client } = await connectAgent(page.request, ["read", "write", "lock"]);
    await buildFixture(client, projectId);
    // Exported pages open in their own context so the Virta editor is never intercepted.
    const context = await browser.newContext({ locale: "en-US" });
    const viewer = await context.newPage();

    await test.step("The static profile, exported from the dialog", async () => {
      await page.getByRole("button", { name: "Main menu" }).click();
      await page.getByRole("menuitem", { name: /^Export/ }).click();
      const dialog = page.getByRole("dialog", { name: "Export" });
      await dialog.getByRole("button", { name: /^Static/ }).click();
      await dialog.getByRole("button", { name: "Export and download" }).click();
      await expect(dialog.getByText("Export ready")).toBeVisible({ timeout: 90_000 });
      const download = page.waitForEvent("download");
      await dialog.getByRole("button", { name: "Download ZIP" }).click();
      const stream = await (await download).createReadStream();
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(chunk as Buffer);
      const files = unzipSync(new Uint8Array(Buffer.concat(chunks))) as Files;

      expect(Object.keys(files)).toEqual(
        expect.arrayContaining([
          "index.html",
          "_pages.html",
          "pages/home.html",
          "pages/detail.html",
          "emails/welcome-mail.html",
          "assets/logo.svg",
          "components/index.js",
          "tokens/tokens.css",
          "tokens/tokens.json",
          "styles/tailwind.css",
          "flows.json",
          "virta.json",
        ]),
      );
      expect(decode(files["tokens/tokens.css"])).toContain("--color-brand: #0a7a5c");
      expect(decode(files["styles/tailwind.css"])).toContain(".bg-brand");
      expect(decode(files["pages/home.html"])).not.toContain("data-vid");
      const flows = JSON.parse(decode(files["flows.json"])) as { trigger: string }[];
      expect(flows).toHaveLength(1);
      expect(flows[0]?.trigger).toBe("click");

      const site = await serve(files);
      try {
        const seen = await watch(context, viewer, site.origin);
        await viewer.goto(`${site.origin}/_pages.html`);
        await expect(viewer.getByRole("link")).toHaveCount(3);
        await viewer.goto(`${site.origin}/`);
        await expect(viewer).toHaveURL(`${site.origin}/pages/home.html`);
        await expect(viewer.locator("html")).toHaveAttribute("data-ready", "yes");
        await expect(viewer.locator("h1")).toHaveCSS("color", BRAND);
        // Tailwind utilities are compiled into the output.
        await expect(viewer.locator("main")).toHaveCSS("background-color", BRAND);
        await expect(viewer.locator("main")).toHaveCSS("padding-top", "24px");
        await expect(viewer.getByRole("img", { name: "Logo" })).toHaveJSProperty(
          "naturalWidth",
          40,
        );
        await expect(viewer.locator("app-card")).toContainText("Card body");
        expect(await viewer.evaluate("customElements.get('app-card') !== undefined")).toBe(true);
        await viewer.getByRole("button", { name: "Toggle" }).click();
        await expect(viewer.locator("#state")).toHaveText("toggled");
        // The prototype flow became a plain navigation.
        await viewer.getByRole("button", { name: "Open detail" }).click();
        await expect(viewer).toHaveURL(`${site.origin}/pages/detail.html`);
        await expect(viewer.getByRole("heading", { name: "Detail" })).toBeVisible();

        await viewer.goto(`${site.origin}/emails/welcome-mail.html`);
        await expect(viewer.getByText("Hello email")).toBeVisible();
        const mail = decode(files["emails/welcome-mail.html"]);
        expect(mail).not.toMatch(/<script|<style|<link/i);
        expect(mail).toContain("color: #0a7a5c");
        await expect(viewer.locator("script, style, link")).toHaveCount(0);
        await expect(viewer.locator("td.note")).toHaveCSS("color", BRAND);
        await expect(viewer.getByRole("img", { name: "Logo" })).toHaveJSProperty(
          "naturalWidth",
          40,
        );

        expect(seen.foreign, "requests that left the exported site").toEqual([]);
        expect(seen.broken).toEqual([]);
        await context.unrouteAll();
      } finally {
        await site.close();
      }
    });

    await test.step("The Vite profile", async () => {
      const files = await exportProfile(page.request, projectId, "vite");
      expect(Object.keys(files)).toEqual(
        expect.arrayContaining([
          "package.json",
          "vite.config.js",
          "src/pages/home.html",
          "src/pages/detail.html",
          "emails/welcome-mail.html",
          "public/assets/logo.svg",
          "src/tokens/tokens.css",
          "src/styles/tailwind.css",
          "src/components/index.js",
          "virta.json",
        ]),
      );
      expect(Object.keys(files)).not.toContain("AGENTS.md");
      const manifest = JSON.parse(decode(files["virta.json"])) as {
        pageFiles: Record<string, string>;
      };
      expect(Object.values(manifest.pageFiles).sort()).toEqual([
        "emails/welcome-mail.html",
        "src/pages/detail.html",
        "src/pages/home.html",
      ]);
      const site = await serve(files);
      try {
        const seen = await watch(context, viewer, site.origin);
        await viewer.goto(`${site.origin}/src/pages/home.html`);
        await expect(viewer.locator("html")).toHaveAttribute("data-ready", "yes");
        await expect(viewer.locator("main")).toHaveCSS("background-color", BRAND);
        await expect(viewer.getByRole("img", { name: "Logo" })).toHaveJSProperty(
          "naturalWidth",
          40,
        );
        await viewer.goto(`${site.origin}/src/pages/detail.html`);
        await expect(viewer.getByRole("heading", { name: "Detail" })).toBeVisible();
        await viewer.goto(`${site.origin}/emails/welcome-mail.html`);
        await expect(viewer.locator("td.note")).toHaveCSS("color", BRAND);
        await expect(viewer.locator("script, style, link")).toHaveCount(0);
        expect(seen.foreign, "requests that left the exported site").toEqual([]);
        expect(seen.broken).toEqual([]);
        await context.unrouteAll();
      } finally {
        await site.close();
      }
    });

    await test.step("The agent profile adds design notes and reference screens", async () => {
      const files = await exportProfile(page.request, projectId, "agent");
      expect(Object.keys(files)).toEqual(
        expect.arrayContaining([
          "AGENTS.md",
          "CLAUDE.md",
          "design/states.md",
          "design/flows.md",
          "src/pages/home.html",
          "virta.json",
        ]),
      );
      const guide = decode(files["AGENTS.md"]);
      expect(guide).toContain("Vite export");
      expect(guide).toContain("`src/pages/home.html`");
      expect(guide).toContain("`emails/welcome-mail.html`");
      expect(decode(files["CLAUDE.md"])).toBe(guide);
      const states = decode(files["design/states.md"]);
      expect(states).toContain("## Home (home)");
      expect(states).toContain("### Toggled");
      expect(states).toContain("Click Toggle.");
      expect(decode(files["design/flows.md"])).toContain("From Home, click Open detail → Detail");
      const screens = Object.keys(files).filter((name) => name.startsWith("design/screens/"));
      expect(screens.sort()).toEqual([
        "design/screens/detail__default__desktop.png",
        "design/screens/home__default__desktop.png",
        "design/screens/welcome-mail__default__desktop.png",
      ]);
      for (const name of screens) {
        expect([...files[name]!.slice(0, 8)], name).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
        expect(states).toContain(`(screens/${name.split("/").pop()})`);
      }
      const site = await serve(files);
      try {
        const seen = await watch(context, viewer, site.origin);
        await viewer.goto(`${site.origin}/src/pages/home.html`);
        await expect(viewer.locator("h1")).toHaveCSS("color", BRAND);
        expect(seen.foreign, "requests that left the exported site").toEqual([]);
        expect(seen.broken).toEqual([]);
        await context.unrouteAll();
      } finally {
        await site.close();
      }
    });
    await context.close();
  });

  test("syncs to a fake GitHub with direct commits, pull requests and auto sync", async ({
    page,
    context,
    newProject,
  }) => {
    test.setTimeout(420_000);
    const github = fakeGithub();
    const repo = `acme/site-${Date.now()}`;
    await github.reset(repo);
    await newProject("Git");
    const projectId = /\/p\/([0-9a-f-]{36})/.exec(page.url())![1]!;
    const { client } = await connectAgent(page.request, ["read", "write", "lock", "git"]);
    const fixture = await buildFixture(client, projectId);
    const edit = async (heading: string) =>
      callTool(client, "page.update", {
        projectId,
        pageId: fixture.detail.pageId,
        mode: "replace",
        sources: { html: `<main><h1>${heading}</h1></main>` },
      });

    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitem", { name: "Git connection" }).click();
    const dialog = page.getByRole("dialog", { name: "Git connection" });

    await test.step("Install the app, pick the repository and save the settings", async () => {
      const popup = context.waitForEvent("page");
      await dialog.getByRole("button", { name: "Install GitHub App" }).last().click();
      const installer = await popup;
      await installer.waitForEvent("close");
      await expect(
        dialog.getByText("Finish installation and authorization on GitHub"),
      ).toBeVisible();
      await dialog.getByRole("button", { name: "Load repositories" }).click();
      await expect(dialog.getByRole("combobox", { name: /^Repository/ })).toHaveValue(repo);
      await dialog.getByLabel("Folder prefix").fill("site");
      const profile = dialog.getByRole("radiogroup", { name: "Export profile" });
      await profile.getByRole("radio", { name: "Vite" }).click();
      await profile.getByRole("radio", { name: "Static" }).click();
      await expect(profile.getByRole("radio", { name: "Static" })).toBeChecked();
      await dialog.getByRole("button", { name: "Save settings" }).click();
      await expect(dialog.getByText(`Connected to ${repo} on main`)).toBeVisible();
    });

    await test.step("A direct sync commits the exported site to the branch", async () => {
      await dialog.getByRole("tab", { name: "Sync" }).click();
      await dialog.getByRole("textbox", { name: "Commit message" }).fill("First sync");
      await dialog.getByRole("button", { name: "Sync now" }).first().click();
      await expect(dialog.getByText("Pushed", { exact: true })).toBeVisible({ timeout: 90_000 });
      const state = await github.repo(repo);
      expect(state.commits[0]).toMatchObject({ message: "First sync" });
      expect(state.pulls).toEqual([]);
      expect(Object.keys(state.files)).toEqual(
        expect.arrayContaining([
          "README.md",
          "site/index.html",
          "site/pages/home.html",
          "site/pages/detail.html",
          "site/emails/welcome-mail.html",
          "site/virta.json",
        ]),
      );
      expect(state.files["site/pages/detail.html"]).toContain("<h1>Detail</h1>");
    });

    await test.step("A commit pushed outside Virta turns the next sync into a pull request", async () => {
      await github.externalCommit(repo, "site/notes.txt", "edited elsewhere", "Hand edit");
      await edit("Detail v2");
      await dialog.getByRole("textbox", { name: "Commit message" }).fill("Blocked sync");
      await dialog.getByRole("button", { name: "Sync now" }).first().click();
      await expect(dialog.getByText("Sync failed", { exact: true })).toBeVisible({
        timeout: 90_000,
      });
      await expect(dialog.getByText("This folder has changes outside Virta.")).toBeVisible();
      // The branch still holds only the hand edit.
      expect((await github.repo(repo)).commits[0]).toMatchObject({ message: "Hand edit" });

      await dialog.getByRole("textbox", { name: "Commit message" }).fill("Review replacement");
      await dialog.getByRole("button", { name: "Propose pull request" }).click();
      await expect(dialog.getByText("PR #1")).toBeVisible({ timeout: 90_000 });
      const state = await github.repo(repo);
      expect(state.pulls).toHaveLength(1);
      expect(state.pulls[0]).toMatchObject({
        number: 1,
        base: "main",
        title: "Review replacement",
      });
      expect(state.pulls[0]?.head).toMatch(/^virta\//);
      expect(state.commits[0]).toMatchObject({ message: "Hand edit" });
    });

    await test.step("Merging the pull request lets direct syncs resume", async () => {
      expect((await github.mergePull(repo, 1)).webhook).toBe(204);
      await edit("Detail v3");
      await dialog.getByRole("textbox", { name: "Commit message" }).fill("After merge");
      await dialog.getByRole("button", { name: "Sync now" }).first().click();
      await expect(dialog.getByText("After merge")).toBeVisible();
      await expect
        .poll(async () => (await github.repo(repo)).commits[0]?.message, { timeout: 90_000 })
        .toBe("After merge");
      const { files } = await github.repo(repo);
      expect(files["site/pages/detail.html"]).toContain("Detail v3");
      expect(files["site/notes.txt"]).toBeUndefined();
    });

    await test.step("Auto sync pushes a commit for each named version", async () => {
      await dialog.getByRole("tab", { name: "Settings" }).click();
      await dialog.getByLabel("Auto-sync on named versions").check();
      await dialog.getByRole("button", { name: "Save settings" }).click();
      await dialog.getByRole("tab", { name: "Sync" }).click();
      await edit("Detail v4");
      await callToolPersisted(client, "version.create", { projectId, name: "Release 2" });
      await expect
        .poll(async () => (await github.repo(repo)).commits[0]?.message, { timeout: 90_000 })
        .toBe("Release 2");
      expect((await github.repo(repo)).files["site/pages/detail.html"]).toContain("Detail v4");
      await expect
        .poll(
          async () => {
            const response = await page.request.get(`${API_URL}/projects/${projectId}/git/sync`);
            const { history } = (await response.json()) as {
              history: { message: string; status: string; sha?: string }[];
            };
            return history[0];
          },
          { message: "the history records the automatic sync", timeout: 30_000 },
        )
        .toMatchObject({ message: "Release 2", status: "succeeded" });
    });
  });
});
