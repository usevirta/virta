import { beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";
import { jsonResponse, type FakeCall } from "../../test/fake-fetch";
import { renderApp } from "../../test/render-app";
import { resolveMcpEndpoint } from "./McpAccess";

const ADA = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  name: "Ada Lovelace",
  locale: null,
  avatarAssetId: null,
};
const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SECRET = `vrt_9f3a${"k".repeat(39)}`;
const CI_TOKEN = {
  id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  name: "CI export job",
  scopes: ["read"],
  prefix: "vrt_c71d0a2b",
  createdAt: "2026-08-30T10:00:00.000Z",
  lastUsedAt: null,
  expiresAt: null,
};

function routes(role: string, extra: Record<string, unknown> = {}) {
  return {
    "GET /auth/me": jsonResponse(ADA),
    "GET /workspaces": jsonResponse([
      { id: WS, name: "Acme", slug: "acme", role, createdAt: "2026-10-01T10:00:00.000Z" },
    ]),
    [`GET /projects/${PID}`]: jsonResponse({
      id: PID,
      workspaceId: WS,
      name: "Checkout",
      slug: "checkout",
      rootDocId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      role,
      createdAt: "2026-10-02T10:00:00.000Z",
      archivedAt: null,
    }),
    [`GET /workspaces/${WS}/api-tokens`]: jsonResponse([CI_TOKEN]),
    ...extra,
  } as Parameters<typeof renderApp>[1];
}

async function openAccess() {
  await page.getByRole("button", { name: "Main menu" }).click();
  await page.getByRole("menuitem", { name: "Agents & API access" }).click();
  const dialog = page.getByRole("dialog", { name: "Agents & API access" });
  await expect.element(dialog).toBeVisible();
  return dialog;
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("API tokens", () => {
  it("creates a token and shows its secret once", async () => {
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`POST /workspaces/${WS}/api-tokens`]: (call: FakeCall) => {
          const body = call.body as { name: string; scopes: string[] };
          return jsonResponse(
            {
              token: {
                id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                name: body.name,
                scopes: body.scopes,
                prefix: SECRET.slice(0, 12),
                createdAt: "2026-12-12T10:00:00.000Z",
                lastUsedAt: null,
                expiresAt: "2027-03-12T10:00:00.000Z",
              },
              secret: SECRET,
            },
            { status: 201 },
          );
        },
      }),
    );
    const dialog = await openAccess();
    await expect.element(dialog.getByText("CI export job")).toBeVisible();
    await expect.element(dialog.getByText("vrt_c71d…")).toBeVisible();
    await expect.element(dialog.getByText("Never used")).toBeVisible();

    await dialog.getByRole("button", { name: "Create token" }).click();
    await dialog.getByRole("button", { name: "Create token" }).click();
    await expect.element(page.getByText("Give the token a name first")).toBeVisible();
    expect(calls.some((call) => call.method === "POST" && !call.url.endsWith("/thumbnails"))).toBe(
      false,
    );

    await dialog.getByRole("textbox", { name: "Name" }).fill("Claude Code on laptop");
    await dialog.getByRole("combobox", { name: "Expires" }).selectOptions("90");
    // `read` is implied by every token: always checked, never optional.
    const read = dialog.getByRole("checkbox", {
      name: "Read projects and workspace member emails",
    });
    await expect.element(read).toBeChecked();
    await expect.element(read).toBeDisabled();
    await expect
      .element(dialog.getByRole("checkbox", { name: "Manage projects" }))
      .not.toBeChecked();

    await dialog.getByRole("checkbox", { name: "Edit pages" }).click();
    await dialog.getByRole("button", { name: "Create token" }).click();
    await expect.element(dialog.getByText(SECRET)).toBeVisible();
    expect(
      calls.find((call) => call.method === "POST" && !call.url.endsWith("/thumbnails"))?.body,
    ).toEqual({
      name: "Claude Code on laptop",
      scopes: ["read", "write"],
      expiresInDays: 90,
    });
    await expect.element(dialog.getByText("Name: Claude Code on laptop")).toBeVisible();
    await expect.element(dialog.getByRole("row", { name: /Claude Code on laptop/ })).toBeVisible();

    await dialog.getByRole("button", { name: "I have copied it" }).click();
    await expect.element(dialog.getByText(SECRET)).not.toBeInTheDocument();
  });

  it("revokes a token after confirmation", async () => {
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("admin", {
        [`DELETE /workspaces/${WS}/api-tokens/${CI_TOKEN.id}`]: new Response(null, {
          status: 204,
        }),
      }),
    );
    const dialog = await openAccess();
    await dialog.getByRole("button", { name: "Revoke CI export job" }).click();
    await page.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect.element(page.getByText("Token “CI export job” revoked")).toBeVisible();
    await expect.element(dialog.getByText("No active tokens.")).toBeVisible();
    expect(calls.some((call) => call.method === "DELETE")).toBe(true);
  });

  it("lets viewers see and revoke their tokens but not create new ones", async () => {
    await renderApp(`/p/${PID}`, routes("viewer"));
    const dialog = await openAccess();
    await expect
      .element(dialog.getByText("Your role (Viewer) can't create API tokens.", { exact: false }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Create token" }))
      .not.toBeInTheDocument();
    await expect
      .element(dialog.getByRole("button", { name: "Revoke CI export job" }))
      .toBeVisible();
  });
});

describe("MCP access", () => {
  const GRANT = {
    id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    clientId: "https://claude.ai/oauth/claude-code-client-metadata",
    clientName: "Claude Code",
    scopes: ["read", "write", "comment"],
    createdAt: "2026-09-12T10:00:00.000Z",
    lastUsedAt: null,
  };

  it("shows the server URL and disconnects an authorized client", async () => {
    const { calls } = await renderApp(
      `/p/${PID}`,
      routes("editor", {
        [`GET /workspaces/${WS}/oauth-grants`]: jsonResponse([GRANT]),
        [`DELETE /workspaces/${WS}/oauth-grants/${GRANT.id}`]: new Response(null, {
          status: 204,
        }),
      }),
    );
    const dialog = await openAccess();
    await dialog.getByRole("tab", { name: "MCP access" }).click();
    await expect.element(dialog.getByText(resolveMcpEndpoint(import.meta.env))).toBeVisible();
    await expect
      .element(dialog.getByRole("listitem").filter({ hasText: "Claude Code" }))
      .toBeVisible();
    await expect.element(dialog.getByText("OAuth 2.1")).toBeVisible();
    await expect
      .element(dialog.getByText("Authorized by Ada Lovelace on", { exact: false }))
      .toBeVisible();

    await dialog.getByRole("button", { name: "Disconnect Claude Code" }).click();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect.element(page.getByText("Claude Code disconnected")).toBeVisible();
    await expect.element(dialog.getByText("No OAuth clients connected.")).toBeVisible();
    expect(calls.some((call) => call.method === "DELETE" && call.url.endsWith(GRANT.id))).toBe(
      true,
    );
  });

  it("builds the endpoint from the configured public URL, on any port", () => {
    expect(resolveMcpEndpoint({ VITE_MCP_URL: "http://localhost:4103/" })).toBe(
      "http://localhost:4103/mcp",
    );
    expect(resolveMcpEndpoint({})).toBe("http://localhost:3103/mcp");
  });
});
