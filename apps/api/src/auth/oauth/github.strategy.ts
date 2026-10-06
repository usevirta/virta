import { z } from "zod";
import {
  fetchProviderJson,
  OAuthError,
  type AuthorizationRequest,
  type CodeExchange,
  type OAuthClient,
  type OAuthFetch,
  type OAuthProvider,
} from "./oauth-provider";

export const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
export const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const GITHUB_EMAILS_URL = "https://api.github.com/user/emails";

// GitHub answers token errors with 200 and an `error` field, so a missing token is the failure signal.
const TokenResponse = z.object({ access_token: z.string().min(1) });
const Emails = z.array(z.object({ email: z.email(), primary: z.boolean(), verified: z.boolean() }));

/** GitHub sign-in: authorization code with PKCE, then the account's primary email if verified. */
export class GithubStrategy implements OAuthProvider {
  readonly id = "github";

  constructor(
    private readonly client: OAuthClient,
    private readonly fetchFn: OAuthFetch,
  ) {}

  authorizationUrl({ state, codeChallenge, redirectUri }: AuthorizationRequest): URL {
    const url = new URL(GITHUB_AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: redirectUri,
      scope: "user:email",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }).toString();
    return url;
  }

  async verifiedEmail({ code, codeVerifier, redirectUri }: CodeExchange): Promise<string> {
    const token = await fetchProviderJson(
      this.fetchFn,
      GITHUB_TOKEN_URL,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          client_id: this.client.clientId,
          client_secret: this.client.clientSecret,
        }),
      },
      TokenResponse,
    );
    const emails = await fetchProviderJson(
      this.fetchFn,
      GITHUB_EMAILS_URL,
      {
        headers: {
          authorization: `Bearer ${token.access_token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "Virta",
        },
      },
      Emails,
    );
    const primary = emails.find((entry) => entry.primary);
    if (!primary?.verified) {
      throw new OAuthError("email_unverified", "GitHub account has no verified primary email");
    }
    return primary.email;
  }
}
