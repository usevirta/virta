import { createHash } from "node:crypto";
import type { OidcStrategy } from "./oidc.strategy";
import type { z } from "zod";

export const OAUTH_PROVIDER_IDS = ["google", "github", "oidc"] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDER_IDS)[number];

/** HTTP client used to reach provider endpoints; injectable so tests never touch the network. */
export const OAUTH_FETCH = Symbol("OAUTH_FETCH");
export type OAuthFetch = typeof fetch;

/** Configured providers, keyed by id. A provider is absent when its credentials are not set. */
export const OAUTH_PROVIDERS = Symbol("OAUTH_PROVIDERS");
export type SignInProvider = OAuthProvider | OidcStrategy;
export type OAuthProviders = ReadonlyMap<OAuthProviderId, SignInProvider>;

export type OAuthClient = { clientId: string; clientSecret: string };

export type AuthorizationRequest = { state: string; codeChallenge: string; redirectUri: string };
export type CodeExchange = { code: string; codeVerifier: string; redirectUri: string };

export interface OAuthProvider {
  readonly id: Exclude<OAuthProviderId, "oidc">;
  /** Where to send the browser to ask the user for consent. */
  authorizationUrl(request: AuthorizationRequest): URL;
  /** Exchanges the code and returns the account's email, only if the provider marks it verified. */
  verifiedEmail(exchange: CodeExchange): Promise<string>;
}

export type OAuthFailure = "provider_error" | "email_unverified" | "domain_not_allowed";

/** A provider-side failure. Messages never carry codes, tokens or provider-supplied text. */
export class OAuthError extends Error {
  constructor(
    readonly reason: OAuthFailure,
    message: string,
  ) {
    super(message);
    this.name = "OAuthError";
  }
}

/** PKCE S256 code challenge for a verifier (RFC 7636 §4.2). */
export function codeChallenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier).digest("base64url");
}

const PROVIDER_TIMEOUT_MS = 10_000;

/**
 * Calls a provider endpoint and parses its JSON body with `schema`. Any transport error, non-2xx
 * status or unexpected body becomes a `provider_error` naming only the endpoint and status.
 */
export async function fetchProviderJson<T>(
  fetchFn: OAuthFetch,
  url: string,
  init: RequestInit,
  schema: z.ZodType<T>,
): Promise<T> {
  const endpoint = new URL(url);
  const label = `${endpoint.host}${endpoint.pathname}`;
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
  } catch (error) {
    const name = error instanceof Error ? error.name : "unknown";
    throw new OAuthError("provider_error", `${label} unreachable (${name})`);
  }
  if (!res.ok) throw new OAuthError("provider_error", `${label} answered ${String(res.status)}`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new OAuthError("provider_error", `${label} returned invalid JSON`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new OAuthError("provider_error", `${label} returned an unexpected body`);
  return parsed.data;
}
