import { createRemoteJWKSet, customFetch, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import { OidcEndpoint } from "../../config/config";
import { normalizeEmail } from "../magic-link.service";
import {
  fetchProviderJson,
  OAuthError,
  type AuthorizationRequest,
  type CodeExchange,
  type OAuthClient,
  type OAuthFetch,
} from "./oauth-provider";

const Discovery = z.object({
  issuer: z.string(),
  authorization_endpoint: OidcEndpoint,
  token_endpoint: OidcEndpoint,
  jwks_uri: OidcEndpoint,
  userinfo_endpoint: OidcEndpoint.optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).default(["client_secret_basic"]),
});
const Tokens = z.object({ id_token: z.string().min(1), access_token: z.string().optional() });
const UserInfo = z.object({
  sub: z.string(),
  email: z.unknown(),
  email_verified: z.unknown().optional(),
});

type Options = OAuthClient & { issuer: string; scopes: string; allowedDomains: string[] };
export type OidcIdentity = { issuer: string; subject: string; email: string };

export function oidcIdentity(claims: JWTPayload, domains: readonly string[]): OidcIdentity {
  if (!claims.iss || !claims.sub || typeof claims.sub !== "string" || claims.sub.length > 255) {
    throw new OAuthError("provider_error", "Missing OIDC identity");
  }
  const email = z.email().max(254).safeParse(claims["email"]);
  if (
    !email.success ||
    (claims["email_verified"] !== undefined && claims["email_verified"] !== true)
  ) {
    throw new OAuthError("email_unverified", "Missing or unverified OIDC email");
  }
  const address = normalizeEmail(email.data);
  if (domains.length && !domains.includes(address.slice(address.lastIndexOf("@") + 1))) {
    throw new OAuthError("domain_not_allowed", "OIDC email domain not allowed");
  }
  return { issuer: claims.iss, subject: claims.sub, email: address };
}

function basicCredential(value: string): string {
  return new URLSearchParams({ v: value }).toString().slice(2);
}

export class OidcStrategy {
  readonly id = "oidc";
  private cached?: {
    metadata: z.infer<typeof Discovery>;
    keys: ReturnType<typeof createRemoteJWKSet>;
    expires: number;
  };

  constructor(
    private readonly client: Options,
    private readonly fetchFn: OAuthFetch,
  ) {}

  private async discover() {
    if (this.cached && this.cached.expires > Date.now()) return this.cached;
    const { issuer } = this.client;
    const metadata = await fetchProviderJson(
      this.fetchFn,
      issuer.replace(/\/$/, "") + "/.well-known/openid-configuration",
      { redirect: "error" },
      Discovery,
    );
    if (metadata.issuer !== issuer) throw new OAuthError("provider_error", "OIDC issuer mismatch");
    const keys = createRemoteJWKSet(new URL(metadata.jwks_uri), { [customFetch]: this.fetchFn });
    this.cached = { metadata, keys, expires: Date.now() + 60 * 60 * 1000 };
    return this.cached;
  }

  async authorizationUrl(request: AuthorizationRequest & { nonce: string }): Promise<URL> {
    const { metadata } = await this.discover();
    const url = new URL(metadata.authorization_endpoint);
    const params = {
      client_id: this.client.clientId,
      redirect_uri: request.redirectUri,
      response_type: "code",
      scope: this.client.scopes,
      state: request.state,
      nonce: request.nonce,
      code_challenge: request.codeChallenge,
      code_challenge_method: "S256",
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return url;
  }

  async verifiedIdentity(exchange: CodeExchange, nonce: string): Promise<OidcIdentity> {
    const { metadata, keys } = await this.discover();
    const { issuer, clientId, clientSecret, allowedDomains } = this.client;
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: exchange.code,
      code_verifier: exchange.codeVerifier,
      redirect_uri: exchange.redirectUri,
    });
    const headers = new Headers({ accept: "application/json" });
    const methods = metadata.token_endpoint_auth_methods_supported;
    if (methods.includes("client_secret_basic")) {
      const credentials = basicCredential(clientId) + ":" + basicCredential(clientSecret);
      headers.set("authorization", "Basic " + Buffer.from(credentials).toString("base64"));
    } else if (methods.includes("client_secret_post")) {
      body.set("client_id", clientId);
      body.set("client_secret", clientSecret);
    } else {
      throw new OAuthError("provider_error", "Unsupported OIDC client authentication");
    }
    const tokens = await fetchProviderJson(
      this.fetchFn,
      metadata.token_endpoint,
      { method: "POST", redirect: "error", headers, body },
      Tokens,
    );
    const { payload } = await jwtVerify(tokens.id_token, keys, {
      issuer,
      audience: clientId,
      requiredClaims: ["sub", "exp", "iat", "nonce"],
      algorithms: [
        "RS256",
        "RS384",
        "RS512",
        "PS256",
        "PS384",
        "PS512",
        "ES256",
        "ES384",
        "ES512",
        "EdDSA",
      ],
    }).catch(() => {
      throw new OAuthError("provider_error", "Invalid OIDC ID token");
    });
    const multiple = Array.isArray(payload.aud) && payload.aud.length > 1;
    if (
      payload["nonce"] !== nonce ||
      ((multiple || payload["azp"] !== undefined) && payload["azp"] !== clientId)
    ) {
      throw new OAuthError("provider_error", "OIDC token binding mismatch");
    }

    // Some providers return profile scopes only from UserInfo. Never mix subjects.
    if (payload["email"] === undefined && tokens.access_token && metadata.userinfo_endpoint) {
      const info = await fetchProviderJson(
        this.fetchFn,
        metadata.userinfo_endpoint,
        {
          redirect: "error",
          headers: { authorization: "Bearer " + tokens.access_token },
        },
        UserInfo,
      );
      if (info.sub !== payload.sub)
        throw new OAuthError("provider_error", "OIDC UserInfo subject mismatch");
      if (payload["email_verified"] !== undefined && payload["email_verified"] !== true)
        throw new OAuthError("email_unverified", "Unverified OIDC email");
      return oidcIdentity({ ...payload, ...info }, allowedDomains);
    }
    return oidcIdentity(payload, allowedDomains);
  }
}
