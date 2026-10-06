import { GITHUB_EMAILS_URL, GITHUB_TOKEN_URL } from "./github.strategy";
import { GOOGLE_TOKEN_URL, GOOGLE_USERINFO_URL } from "./google.strategy";
import type { OAuthFetch } from "./oauth-provider";

export type RecordedCall = { url: string; method: string; headers: Headers; body: string };

export type FakeAccounts = {
  google?: { email?: string; email_verified?: boolean };
  github?: { email: string; primary: boolean; verified: boolean }[];
  /** Status the token endpoints answer with; 200 by default. */
  tokenStatus?: number;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/**
 * In-memory stand-in for the Google and GitHub endpoints. Codes and tokens are fixed strings so
 * tests can assert they are forwarded, and every call is recorded.
 */
export function fakeProviders(accounts: () => FakeAccounts): {
  fetch: OAuthFetch;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const respond = (input: Parameters<OAuthFetch>[0], init?: RequestInit): Response => {
    const url = input instanceof Request ? input.url : input.toString();
    const headers = new Headers(init?.headers);
    const body = init?.body instanceof URLSearchParams ? init.body.toString() : "";
    calls.push({ url, method: init?.method ?? "GET", headers, body });
    const current = accounts();
    const authorized = headers.get("authorization") === "Bearer provider-access-token";
    switch (url) {
      case GOOGLE_TOKEN_URL:
      case GITHUB_TOKEN_URL: {
        const params = new URLSearchParams(body);
        if (params.get("code") !== "provider-code" || !params.get("code_verifier")) {
          return url === GITHUB_TOKEN_URL
            ? json({ error: "bad_verification_code" })
            : json({ error: "invalid_grant" }, 400);
        }
        return json(
          { access_token: "provider-access-token", token_type: "Bearer" },
          current.tokenStatus,
        );
      }
      case GOOGLE_USERINFO_URL:
        return authorized ? json({ sub: "google-sub", ...current.google }) : json({}, 401);
      case GITHUB_EMAILS_URL:
        return authorized ? json(current.github ?? []) : json({}, 401);
      default:
        return json({ error: "not_found" }, 404);
    }
  };
  const fetchFn: OAuthFetch = (input, init) => Promise.resolve(respond(input, init));
  return { fetch: fetchFn, calls };
}
