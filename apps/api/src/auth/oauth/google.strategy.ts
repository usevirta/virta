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

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

const TokenResponse = z.object({ access_token: z.string().min(1) });
const UserInfo = z.object({
  sub: z.string().min(1),
  email: z.email().optional(),
  email_verified: z.boolean().optional(),
});

/**
 * Google sign-in through OpenID Connect: authorization code with PKCE, then the userinfo endpoint
 * (fetched over TLS with the access token just issued to this client) for `email_verified`.
 */
export class GoogleStrategy implements OAuthProvider {
  readonly id = "google";

  constructor(
    private readonly client: OAuthClient,
    private readonly fetchFn: OAuthFetch,
  ) {}

  authorizationUrl({ state, codeChallenge, redirectUri }: AuthorizationRequest): URL {
    const url = new URL(GOOGLE_AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: this.client.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email",
      state,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return url;
  }

  async verifiedEmail({ code, codeVerifier, redirectUri }: CodeExchange): Promise<string> {
    const token = await fetchProviderJson(
      this.fetchFn,
      GOOGLE_TOKEN_URL,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: codeVerifier,
          redirect_uri: redirectUri,
          client_id: this.client.clientId,
          client_secret: this.client.clientSecret,
        }),
      },
      TokenResponse,
    );
    const profile = await fetchProviderJson(
      this.fetchFn,
      GOOGLE_USERINFO_URL,
      { headers: { authorization: `Bearer ${token.access_token}`, accept: "application/json" } },
      UserInfo,
    );
    if (!profile.email || profile.email_verified !== true) {
      throw new OAuthError("email_unverified", "Google account has no verified email");
    }
    return profile.email;
  }
}
