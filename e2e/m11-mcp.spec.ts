import { createHash, randomBytes } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { test } from "./helpers/editor";
import {
  API_URL,
  MCP_URL,
  callTool,
  callToolError,
  callToolRawPersisted,
  connectWithSecret,
  type Agent,
} from "./helpers/mcp-client";
import { updateCountsByActor } from "./helpers/project-doc";

test.use({ locale: "en-US", viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });

const PAGE_HTML = `<main><h1>Checkout</h1><button id="pay">Pay now</button></main>`;

/** Creates an API token in the "Agents & API access" dialog and returns its one-time secret. */
async function createTokenInUi(page: Page, name: string, scopes: string[]) {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Agents & API access" }).click();
  const dialog = page.getByRole("dialog", { name: "Agents & API access" });
  await dialog.getByRole("button", { name: "Create token" }).click();
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  for (const scope of scopes) await dialog.getByRole("checkbox", { name: scope }).check();
  await dialog.getByRole("button", { name: "Create token" }).last().click();
  const secret = await dialog
    .getByRole("region", { name: "New token" })
    .locator("code")
    .innerText();
  expect(secret).toMatch(/^vrt_/);
  await dialog.getByRole("button", { name: "I have copied it" }).click();
  await dialog.getByRole("button", { name: "Close" }).first().click();
  await expect(dialog).toBeHidden();
  return secret;
}

/** Lock call with the signed-in user's session: what the editor sends when a human edits code. */
async function lockCall(page: Page, method: "POST" | "DELETE", path: string, body?: unknown) {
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

function vidOf(html: string, id: string) {
  const tag = new RegExp(`<[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? "";
  const vid = /data-vid="([0-9a-z]{8})"/.exec(tag)?.[1];
  if (!vid) throw new Error(`Missing vid for #${id}`);
  return vid;
}

test.describe("M11 MCP", () => {
  test("an agent edits a project live: avatar, guide, locks, orphaned refs, comments and renders", async ({
    page,
    newProject,
  }) => {
    test.setTimeout(240_000);
    await newProject("Agent");
    const projectId = /\/p\/([0-9a-f-]{36})/.exec(page.url())![1]!;
    const me = (await (await page.request.get(`${API_URL}/auth/me`)).json()) as { name: string };
    const tokenName = `Claude Code ${Date.now()}`;
    let agent: Agent;

    await test.step("Create an API token in the UI and connect the client", async () => {
      const secret = await createTokenInUi(page, tokenName, [
        "Edit pages",
        "Acquire locks",
        "Comment",
      ]);
      agent = await connectWithSecret(secret, "e2e-client");
      const { tools } = await agent.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(["page.update", "page.render", "comment.create", "flow.create"]),
      );
    });

    const { boards } = await callTool<{ boards: { id: string }[] }>(agent!, "project.get", {
      projectId,
    });
    const boardId = boards[0]!.id;

    await test.step("The agent appears as an avatar in the web app", async () => {
      await expect(
        page
          .locator(".pr-avatars")
          .getByRole("img", { name: new RegExp(`${tokenName} · ${me.name}`) }),
      ).toBeVisible({ timeout: 30_000 });
    });

    await test.step("The guide is served as a resource", async () => {
      const { contents } = await agent.readResource({ uri: `virta://projects/${projectId}/guide` });
      const text = (contents[0] as { text: string }).text;
      expect(text).toContain("data-vid");
      expect(text).toContain("var(--");
    });

    const created = await callTool<{ pageId: string; frameId: string }>(agent!, "page.create", {
      projectId,
      name: "Checkout",
      frame: { boardId, x: 0, y: 0 },
      sources: { html: PAGE_HTML },
    });
    const frame = page.frameLocator(`[data-node-id="${created.frameId}"] iframe`);

    await test.step("page.update changes the frame live", async () => {
      await expect(frame.getByRole("heading", { name: "Checkout" })).toBeVisible({
        timeout: 30_000,
      });
      await callTool(agent, "page.update", {
        projectId,
        pageId: created.pageId,
        mode: "replace",
        sources: { html: `<main><h1>Payment</h1><button id="pay">Pay now</button></main>` },
      });
      await expect(frame.getByRole("heading", { name: "Payment" })).toBeVisible({
        timeout: 30_000,
      });
    });

    await test.step("A page locked by the human answers locked", async () => {
      const sourceDocId = await page.evaluate<string>(`(() => {
        const { project } = window.__virtaDev;
        return project.doc.getMap("pages").toJSON()["${created.pageId}"].sourceDocId;
      })()`);
      const path = `/projects/${projectId}/locks/${sourceDocId}`;
      const acquired = await lockCall(page, "POST", path);
      expect(acquired.status).toBe(200);
      try {
        const error = await callToolError(agent, "page.update", {
          projectId,
          pageId: created.pageId,
          mode: "replace",
          sources: { html: `<main><h1>Blocked</h1></main>` },
        });
        expect(error).toMatchObject({ code: "locked", holder: me.name });
        expect(error).toHaveProperty("since");
        await expect(frame.getByRole("heading", { name: "Payment" })).toBeVisible();
      } finally {
        await lockCall(page, "DELETE", path, { token: acquired.json["token"] });
      }
      // With the lock released the agent may write again.
      await callTool(agent, "page.update", {
        projectId,
        pageId: created.pageId,
        mode: "replace",
        sources: { html: `<main><h1>Payment</h1><button id="pay">Pay now</button></main>` },
      });
    });

    await test.step("Removing a flow source element answers orphaned_refs until forced", async () => {
      const target = await callTool<{ pageId: string; frameId: string }>(agent, "page.create", {
        projectId,
        name: "Receipt",
        frame: { boardId, x: 1600, y: 0 },
        sources: { html: `<main><h1>Receipt</h1></main>` },
      });
      const source = await callTool<{ html: string }>(agent, "page.get", {
        projectId,
        pageId: created.pageId,
      });
      const { flowId } = await callTool<{ flowId: string }>(agent, "flow.create", {
        projectId,
        boardId,
        flow: {
          from: { frameId: created.frameId, vid: vidOf(source.html, "pay") },
          trigger: "click",
          to: { frameId: target.frameId },
        },
      });
      const without = `<main><h1>Payment</h1></main>`;
      const refused = await callToolError(agent, "page.update", {
        projectId,
        pageId: created.pageId,
        mode: "replace",
        sources: { html: without },
      });
      expect(refused.code).toBe("orphaned_refs");
      expect(JSON.stringify(refused)).toContain(flowId);
      await expect(frame.getByRole("button", { name: "Pay now" })).toBeVisible();

      await callTool(agent, "page.update", {
        projectId,
        pageId: created.pageId,
        mode: "replace",
        sources: { html: without },
        force: true,
      });
      await expect(frame.getByRole("button", { name: "Pay now" })).toBeHidden({ timeout: 30_000 });
    });

    await test.step("A comment created by the agent shows in the UI with the agent badge", async () => {
      await callTool(agent, "comment.create", {
        projectId,
        anchor: { kind: "board", boardId, x: 300, y: 300 },
        body: { nodes: [{ type: "text", text: "Please review the payment copy" }] },
      });
      const pin = page.locator(".cm-pin");
      await expect(pin).toHaveCount(1, { timeout: 30_000 });
      await pin.click();
      await expect(page.getByText("Please review the payment copy")).toBeVisible();
      await expect(page.getByText("Agent", { exact: true })).toBeVisible();
    });

    await test.step("page.render returns a PNG with the requested size", async () => {
      const raw = await callToolRawPersisted(agent, "page.render", {
        projectId,
        pageId: created.pageId,
        viewport: { width: 640, height: 480 },
      });
      const image = raw.content.find((block) => block.type === "image");
      expect(image?.mimeType).toBe("image/png");
      const bytes = Buffer.from(image?.data ?? "", "base64");
      expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(bytes.readUInt32BE(16)).toBe(640);
      expect(bytes.readUInt32BE(20)).toBe(480);
    });

    await test.step("Agent writes are recorded with actor_kind agent", async () => {
      await expect
        .poll(async () => (await updateCountsByActor(projectId)).agent, { timeout: 30_000 })
        .toBeGreaterThan(0);
    });
    await agent!.close();
  });

  test("an MCP client authorizes through OAuth and the consent screen", async ({
    page,
    newProject,
  }) => {
    test.setTimeout(120_000);
    await newProject("OAuth");
    const projectId = /\/p\/([0-9a-f-]{36})/.exec(page.url())![1]!;
    const redirectUri = "http://127.0.0.1:53682/callback";

    const metadata = (await (
      await fetch(`${new URL(MCP_URL).origin}/.well-known/oauth-protected-resource/mcp`)
    ).json()) as { resource: string; authorization_servers: string[] };
    expect(metadata.resource).toBe(MCP_URL);
    const server = (await (
      await fetch(`${metadata.authorization_servers[0]}/.well-known/oauth-authorization-server`)
    ).json()) as {
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint: string;
      code_challenge_methods_supported: string[];
    };
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);

    const registered = await fetch(server.registration_endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "E2E OAuth client",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    });
    expect(registered.status).toBe(201);
    const { client_id: clientId } = (await registered.json()) as { client_id: string };

    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(8).toString("hex");
    const authorize = new URL(server.authorization_endpoint);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      scope: "read write lock",
      resource: metadata.resource,
      state,
    }).toString();

    const callback = page.waitForRequest((request) => request.url().startsWith(redirectUri));
    await page.route(`${redirectUri}**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "Authorized" }),
    );
    await page.goto(authorize.href);
    await expect(
      page.getByRole("heading", { name: "Allow E2E OAuth client to access Virta?" }),
    ).toBeVisible();
    await expect(page.getByText("Unverified")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Workspace" })).toBeVisible();
    await page.getByRole("button", { name: "Allow", exact: true }).click();
    const redirected = new URL((await callback).url());
    expect(redirected.searchParams.get("state")).toBe(state);
    const code = redirected.searchParams.get("code");
    expect(code).toBeTruthy();

    const token = await fetch(server.token_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: code!,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        client_id: clientId,
        resource: metadata.resource,
      }),
    });
    expect(token.status).toBe(200);
    const { access_token: accessToken } = (await token.json()) as { access_token: string };

    const agent = await connectWithSecret(accessToken, "E2E OAuth client");
    const identity = await callTool<{ credentialKind: string; clientName: string }>(
      agent,
      "session.whoami",
      {},
    );
    expect(identity).toMatchObject({ credentialKind: "oauth", clientName: "E2E OAuth client" });
    const project = await callTool<{ id: string }>(agent, "project.get", { projectId });
    expect(project.id).toBe(projectId);

    await page.unroute(`${redirectUri}**`);
    await page.goto(`/p/${projectId}`);
    await page.getByRole("button", { name: "Main menu" }).click();
    await page.getByRole("menuitem", { name: "Agents & API access" }).click();
    const dialog = page.getByRole("dialog", { name: "Agents & API access" });
    await dialog.getByRole("tab", { name: "MCP access" }).click();
    await expect(dialog.getByText("E2E OAuth client")).toBeVisible();
    await agent.close();
  });
});
