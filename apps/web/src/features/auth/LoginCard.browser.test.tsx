import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ApiProvider } from "../../app/api-context";
import { errorResponse, fakeApi, type FakeResponse } from "../../test/fake-fetch";
import { ThemeProvider } from "../../ui";
import { LoginCard, type LoginCardProps } from "./LoginCard";

const ACCEPTED = new Response(null, { status: 202 });

async function renderCard(route: FakeResponse, props: Partial<LoginCardProps> = {}) {
  const api = fakeApi({ "POST /auth/magic-link": route });
  await render(
    <ThemeProvider>
      <ApiProvider client={api.client}>
        <LoginCard providers={["google", "github"]} {...props} />
      </ApiProvider>
    </ThemeProvider>,
  );
  return api;
}

const emailField = () => page.getByRole("textbox", { name: "Work email" });
const submitButton = () => page.getByRole("button", { name: "Email me a sign-in link" });

describe("LoginCard", () => {
  it("idle: shows a labelled email field, the submit button and the enabled providers", async () => {
    await renderCard(ACCEPTED);
    await expect
      .element(page.getByRole("heading", { level: 1, name: "Welcome back" }))
      .toBeVisible();
    await expect.element(emailField()).toBeVisible();
    await expect.element(submitButton()).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Google" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "GitHub" })).toBeVisible();
  });

  it("hides social buttons when no provider is enabled", async () => {
    await renderCard(ACCEPTED, { providers: [] });
    await expect.element(submitButton()).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Google" })).not.toBeInTheDocument();
  });

  it("error: validates the email locally, announces it and focuses the field", async () => {
    const api = await renderCard(ACCEPTED);
    await submitButton().click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter your email to receive a link.");
    await expect.element(emailField()).toHaveFocus();
    await expect.element(emailField()).toHaveAttribute("aria-invalid", "true");

    await emailField().fill("not-an-email");
    await submitButton().click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Enter a valid email address.");
    expect(api.calls).toHaveLength(0);
  });

  it("sending then sent: posts the email with the locale and moves focus to the new title", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const api = await renderCard(async () => {
      await gate;
      return new Response(null, { status: 202 });
    });

    await emailField().fill("ada@example.com");
    await submitButton().click();
    await expect
      .element(page.getByRole("button", { name: "Sending…" }))
      .toHaveAttribute("aria-disabled", "true");
    await expect
      .element(page.getByRole("status").first())
      .toHaveTextContent("Sending your sign-in link");

    release();
    const title = page.getByRole("heading", { level: 1, name: "Check your inbox" });
    await expect.element(title).toBeVisible();
    await expect.element(title).toHaveFocus();
    await expect.element(page.getByText("ada@example.com", { exact: false })).toBeVisible();
    expect(api.calls).toEqual([
      {
        method: "POST",
        url: "/auth/magic-link",
        body: { email: "ada@example.com", locale: "en" },
        credentials: "include",
      },
    ]);
  });

  it("sent: resend is on a cooldown and the back link returns to the focused form", async () => {
    await renderCard(ACCEPTED);
    await emailField().fill("ada@example.com");
    await submitButton().click();
    await expect
      .element(page.getByRole("button", { name: /Resend in \d+s/ }))
      .toHaveAttribute("aria-disabled", "true");

    await page.getByRole("button", { name: "Use a different email" }).click();
    await expect.element(emailField()).toHaveFocus();
    await expect.element(emailField()).toHaveValue("ada@example.com");
  });

  it("error: shows the translated server error with the retry hint on a 429", async () => {
    await renderCard(() => errorResponse(429, "rate_limited", { "retry-after": "90" }));
    await emailField().fill("ada@example.com");
    await submitButton().click();
    await expect.element(page.getByText(/Too many attempts/)).toBeVisible();
    await expect.element(page.getByText("You can try again in 90s.")).toBeVisible();
    await expect.element(submitButton()).toBeVisible();
    await expect.element(emailField()).toHaveValue("ada@example.com");
  });

  it("error: reports an unreachable server", async () => {
    await renderCard(() => Promise.reject(new TypeError("Failed to fetch")));
    await emailField().fill("ada@example.com");
    await submitButton().click();
    await expect.element(page.getByText(/We couldn't reach the server/)).toBeVisible();
  });

  it("oauth: starts the provider flow on the API", async () => {
    const onOAuthStart = vi.fn();
    await renderCard(ACCEPTED, { onOAuthStart });
    await page.getByRole("button", { name: "Google" }).click();
    expect(onOAuthStart).toHaveBeenCalledWith("http://api.test/auth/oauth/google/start");
  });

  it("offers OIDC alongside email and starts it from the keyboard", async () => {
    const onOAuthStart = vi.fn();
    await renderCard(ACCEPTED, { providers: [], oidcDisplayName: "Authentik", onOAuthStart });
    await expect.element(emailField()).toBeVisible();
    const button = page.getByRole("button", { name: "Sign in with Authentik" });
    await expect.element(button).toBeVisible();
    button.element().focus();
    await userEvent.keyboard("{Enter}");
    expect(onOAuthStart).toHaveBeenCalledWith("http://api.test/auth/oauth/oidc/start");
  });

  it.each([
    ["oauth_denied", "cancelled at the provider"],
    ["oauth_invalid_state", "expired or belongs to another browser"],
    ["oauth_email_unverified", "has no verified email address"],
    ["oauth_domain_not_allowed", "does not allow sign-in from this email domain"],
  ] as const)("announces %s in provider-only mode", async (authError, message) => {
    await renderCard(ACCEPTED, {
      providers: [],
      magicLink: false,
      oidcDisplayName: "Authentik",
      authError,
    });
    await expect.element(page.getByRole("alert")).toMatchTextContent(message);
    await expect.element(emailField()).not.toBeInTheDocument();
    await expect.element(submitButton()).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Sign in with Authentik" }))
      .toBeVisible();
  });

  it("shows a callback failure above the form", async () => {
    await renderCard(ACCEPTED, { authError: "oauth_denied" });
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Sign-in was cancelled at the provider.");
  });

  it("explains an invalid link and lets the user request another", async () => {
    await renderCard(ACCEPTED, { authError: "magic_link_invalid" });
    await expect
      .element(page.getByRole("alert").first())
      .toMatchTextContent("expired or was already used. Enter your email to get a new one.");
    await expect.element(emailField()).toBeVisible();
    await expect.element(submitButton()).toBeVisible();
    await emailField().fill("ada@example.com");
    await submitButton().click();
    await expect.element(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
  });

  it("submits with the keyboard", async () => {
    const api = await renderCard(ACCEPTED);
    await userEvent.click(emailField());
    await userEvent.keyboard("ada@example.com{Enter}");
    await expect.element(page.getByRole("heading", { name: "Check your inbox" })).toBeVisible();
    expect(api.calls).toHaveLength(1);
  });
});
