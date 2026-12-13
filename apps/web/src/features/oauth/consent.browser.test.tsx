import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { errorResponse, jsonResponse, type FakeCall } from "../../test/fake-fetch";
import { renderApp } from "../../test/render-app";
import { consentNavigation } from "./ConsentScreen";
import { readOAuthResume } from "./oauth-resume";

const ADA = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  name: "Ada Lovelace",
  locale: null,
  avatarAssetId: null,
};
const ACME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LAB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REQUEST = "r".repeat(43);
const CONSENT = `/oauth/consent?request=${REQUEST}`;
const REQUEST_DTO = {
  clientId: "https://desk-agent.example/oauth/desk-agent-client-metadata",
  clientName: "Desk Agent",
  verified: true,
  redirectUri: "http://localhost:43123/callback",
  localRedirect: true,
  scopes: ["read", "write", "comment", "lock", "wireframe"],
};

const workspaces = (labRole = "viewer") =>
  jsonResponse([
    { id: ACME, name: "Acme", slug: "acme", role: "editor", createdAt: "2026-10-01T10:00:00Z" },
    { id: LAB, name: "Lab", slug: "lab", role: labRole, createdAt: "2026-10-01T10:00:00Z" },
  ]);

let assign: ReturnType<typeof vi.fn<(url: string) => void>>;

beforeEach(async () => {
  await page.viewport(1440, 900);
  assign = vi.fn<(url: string) => void>();
  vi.spyOn(consentNavigation, "assign").mockImplementation(assign);
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("OAuth consent screen", () => {
  it("shows the client, its return address and the scopes, then allows", async () => {
    const { calls } = await renderApp(CONSENT, {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": workspaces(),
      [`GET /oauth/requests/${REQUEST}`]: jsonResponse(REQUEST_DTO),
      [`POST /oauth/requests/${REQUEST}/approve`]: jsonResponse({
        redirectTo: "http://localhost:43123/callback?code=abc&state=s&iss=http%3A%2F%2Fapi.test",
      }),
    });
    await expect
      .element(page.getByRole("heading", { name: "Allow Desk Agent to access Virta?" }))
      .toBeVisible();
    await expect.element(page.getByText("desk-agent.example")).toBeVisible();
    await expect.element(page.getByText("localhost:43123")).toBeVisible();
    await expect.element(page.getByText("Unverified", { exact: true })).not.toBeInTheDocument();
    await expect
      .element(page.getByText("This client runs on your computer.", { exact: false }))
      .toBeVisible();
    // Only workspaces where the role may connect agents are offered.
    const select = page.getByLabelText("Workspace");
    await expect.element(select).toHaveValue(ACME);
    await expect.element(page.getByRole("option", { name: "Lab" })).not.toBeInTheDocument();
    await expect.element(page.getByText("Propose wireframes")).toBeVisible();

    await page.getByRole("button", { name: "Allow" }).click();
    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledWith(
        "http://localhost:43123/callback?code=abc&state=s&iss=http%3A%2F%2Fapi.test",
      );
    });
    const approve = calls.find((call: FakeCall) => call.url.endsWith("/approve"));
    expect(approve?.body).toEqual({ workspaceId: ACME });
  });

  it("requires explicit approval for additional permissions", async () => {
    const { calls } = await renderApp(CONSENT, {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": workspaces(),
      [`GET /oauth/requests/${REQUEST}`]: jsonResponse({
        ...REQUEST_DTO,
        scopes: ["read", "projects", "members", "git"],
      }),
      [`POST /oauth/requests/${REQUEST}/approve`]: jsonResponse({
        redirectTo: "http://localhost:43123/callback",
      }),
    });
    const projects = page.getByRole("checkbox", { name: "Manage projects" });
    await expect.element(projects).not.toBeChecked();
    await expect
      .element(page.getByRole("checkbox", { name: /Manage members/ }))
      .not.toBeInTheDocument();
    await projects.click();
    await page.getByRole("button", { name: "Allow" }).click();
    await vi.waitFor(() =>
      expect(calls.find((call) => call.url.endsWith("/approve"))?.body).toEqual({
        workspaceId: ACME,
        approved: ["projects"],
      }),
    );
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("http://localhost:43123/callback"));
  });

  it("shows a dynamically registered client by its opaque id, its name unverified", async () => {
    // The shape of an id returned by `POST /oauth/register`.
    const clientId = `vcl_${"Ab3_-".repeat(8)}xyz`;
    await renderApp(CONSENT, {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": workspaces(),
      [`GET /oauth/requests/${REQUEST}`]: jsonResponse({
        ...REQUEST_DTO,
        clientId,
        clientName: "Totally Desk Agent",
        verified: false,
        redirectUri: "https://callback.example.net/oauth",
        localRedirect: false,
      }),
      [`POST /oauth/requests/${REQUEST}/approve`]: jsonResponse({
        redirectTo: "https://callback.example.net/oauth?code=abc",
      }),
    });
    await expect
      .element(page.getByRole("heading", { name: "Allow Totally Desk Agent to access Virta?" }))
      .toBeVisible();
    await expect.element(page.getByText(clientId)).toBeVisible();
    await expect.element(page.getByText("Unverified", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Virta has not verified its name.", { exact: false }))
      .toBeVisible();
    await expect.element(page.getByText("callback.example.net", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Allow" }).click();
    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledWith("https://callback.example.net/oauth?code=abc");
    });
  });

  it("switches workspace and denies back to the client", async () => {
    await renderApp(CONSENT, {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": workspaces("admin"),
      [`GET /oauth/requests/${REQUEST}`]: jsonResponse({ ...REQUEST_DTO, localRedirect: false }),
      [`POST /oauth/requests/${REQUEST}/deny`]: jsonResponse({
        redirectTo: "http://localhost:43123/callback?error=access_denied",
      }),
    });
    await page.getByLabelText("Workspace").selectOptions("Lab");
    await expect.element(page.getByText("Not allowed for your role")).not.toBeInTheDocument();
    await expect
      .element(page.getByText("This client runs on your computer.", { exact: false }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Deny" }).click();
    await vi.waitFor(() => {
      expect(assign).toHaveBeenCalledWith("http://localhost:43123/callback?error=access_denied");
    });
  });

  it("explains an expired request and errors reported by the authorization endpoint", async () => {
    await renderApp(CONSENT, {
      "GET /auth/me": jsonResponse(ADA),
      [`GET /oauth/requests/${REQUEST}`]: errorResponse(404, "not_found"),
    });
    await expect.element(page.getByText("This request has expired")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Allow" })).not.toBeInTheDocument();
  });

  it("explains a refused client without any decision to take", async () => {
    await renderApp("/oauth/consent?error=invalid_redirect_uri", {
      "GET /auth/me": jsonResponse(ADA),
    });
    await expect
      .element(page.getByText("The app asked to return to an address it did not register."))
      .toBeVisible();
  });

  it("sends a signed-out visitor to sign in and resumes the request afterwards", async () => {
    await renderApp(CONSENT, {
      "GET /auth/me": errorResponse(401, "unauthenticated"),
      "GET /auth/config": jsonResponse({ methods: ["oidc"], oidcDisplayName: "Authentik" }),
    });
    await expect
      .element(page.getByRole("button", { name: "Sign in with Authentik" }))
      .toBeVisible();
    await expect.element(page.getByRole("textbox")).not.toBeInTheDocument();
    await expect.element(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    expect(readOAuthResume()).toBe(CONSENT);
  });

  it("opens a remembered consent first after signing in", async () => {
    localStorage.setItem(
      "virta.oauthResume",
      JSON.stringify({ path: CONSENT, until: Date.now() + 60_000 }),
    );
    await renderApp("/", {
      "GET /auth/me": jsonResponse(ADA),
      "GET /workspaces": workspaces(),
      [`GET /oauth/requests/${REQUEST}`]: jsonResponse(REQUEST_DTO),
    });
    await expect
      .element(page.getByRole("heading", { name: "Allow Desk Agent to access Virta?" }))
      .toBeVisible();
    expect(readOAuthResume()).toBeNull();
  });
});
