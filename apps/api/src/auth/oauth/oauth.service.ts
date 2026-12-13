import { timingSafeEqual } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { NotFoundError } from "@virta/schema/errors";
import { z } from "zod";
import { apiUrl, CONFIG, type Config } from "../../config/config";
import { REDIS } from "../../redis/redis.module";
import { UsersService, type UserProfile } from "../../users/users.service";
import { normalizeEmail } from "../magic-link.service";
import { RateLimiter } from "../rate-limiter";
import { generateToken, hashToken } from "../tokens";
import { GithubStrategy } from "./github.strategy";
import { GoogleStrategy } from "./google.strategy";
import {
  codeChallenge,
  OAUTH_PROVIDER_IDS,
  OAUTH_PROVIDERS,
  OAuthError,
  type OAuthFetch,
  type SignInProvider,
  type OAuthProviderId,
  type OAuthProviders,
} from "./oauth-provider";
import { OidcStrategy } from "./oidc.strategy";
import type { Redis } from "ioredis";

/** The only error codes an OAuth callback ever puts in the redirect to the web app. */
export const OAUTH_ERROR_CODES = [
  "oauth_failed",
  "oauth_denied",
  "oauth_email_unverified",
  "oauth_invalid_state",
  "oauth_domain_not_allowed",
] as const;
export type OAuthErrorCode = (typeof OAUTH_ERROR_CODES)[number];

/** Builds the providers whose client id and secret are both configured. */
export function createOAuthProviders(config: Config, fetchFn: OAuthFetch): OAuthProviders {
  const providers = new Map<OAuthProviderId, SignInProvider>();
  if (config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET) {
    const client = { clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET };
    providers.set("google", new GoogleStrategy(client, fetchFn));
  }
  if (config.GITHUB_CLIENT_ID && config.GITHUB_CLIENT_SECRET) {
    const client = { clientId: config.GITHUB_CLIENT_ID, clientSecret: config.GITHUB_CLIENT_SECRET };
    providers.set("github", new GithubStrategy(client, fetchFn));
  }
  if (config.OIDC_ISSUER && config.OIDC_CLIENT_ID && config.OIDC_CLIENT_SECRET) {
    providers.set(
      "oidc",
      new OidcStrategy(
        {
          issuer: config.OIDC_ISSUER,
          clientId: config.OIDC_CLIENT_ID,
          clientSecret: config.OIDC_CLIENT_SECRET,
          scopes: config.OIDC_SCOPES,
          allowedDomains: config.OIDC_ALLOWED_DOMAINS,
        },
        fetchFn,
      ),
    );
  }
  return providers;
}

export const InvitationQuery = z.object({
  invite: z.uuid().optional(),
  project: z.uuid().optional(),
});

const PendingSignIn = InvitationQuery.extend({
  nonce: z.string().min(43).optional(),
  provider: z.enum(OAUTH_PROVIDER_IDS),
  codeVerifier: z.string().min(43).max(128),
});

const stateKey = (state: string) => `oauth-state:${hashToken(state)}`;

/** Constant-time equality on digests, so neither content nor length leaks through timing. */
function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(hashToken(a), "hex"), Buffer.from(hashToken(b), "hex"));
}

export type OAuthCallback = {
  /** `state` echoed by the provider. */
  state?: string | undefined;
  /** `state` held by the browser's short-lived cookie. */
  cookieState?: string | undefined;
  iss?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
};

export type OAuthResult = { user: UserProfile; landing: string } | { error: OAuthErrorCode };

/**
 * Authorization code flow with PKCE (S256). The state is random, single use, stored server-side
 * with the code verifier, and bound to the browser that started the flow through a cookie.
 */
@Injectable()
export class OAuthService {
  private readonly logger = new Logger("OAuth");

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(OAUTH_PROVIDERS) private readonly providers: OAuthProviders,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(UsersService) private readonly users: UsersService,
  ) {}

  get stateTtlSeconds(): number {
    return this.config.OAUTH_STATE_TTL_SECONDS;
  }

  /** Configured providers in a stable order. */
  configured(): OAuthProviderId[] {
    return OAUTH_PROVIDER_IDS.filter((id) => this.providers.has(id));
  }

  /** Callback URL registered with the provider, always derived from API_URL. */
  redirectUri(id: OAuthProviderId): string {
    return apiUrl(this.config, `/auth/oauth/${id}/callback`).toString();
  }

  /** Starts a sign-in: stores state and verifier, returns the state and the provider URL. */
  async start(
    id: OAuthProviderId,
    ip: string,
    invitation: z.infer<typeof InvitationQuery> = {},
  ): Promise<{ state: string; url: URL }> {
    const provider = this.provider(id);
    await this.rateLimiter.hit({
      key: `oauth:ip:${ip}`,
      limit: this.config.OAUTH_START_IP_LIMIT,
      windowSeconds: this.config.OAUTH_RATE_WINDOW_SECONDS,
    });
    const state = generateToken();
    const codeVerifier = generateToken();
    const nonce = generateToken();
    const url = await provider.authorizationUrl({
      state,
      nonce,
      codeChallenge: codeChallenge(codeVerifier),
      redirectUri: this.redirectUri(id),
    });
    await this.redis.set(
      stateKey(state),
      JSON.stringify({ ...invitation, provider: id, codeVerifier, nonce }),
      "EX",
      this.stateTtlSeconds,
    );
    return { state, url };
  }

  /**
   * Finishes a sign-in. The state is consumed before anything else, so every callback attempt
   * burns it. Returns the (possibly new) user matched by verified email, or a fixed error code.
   */
  async complete(id: OAuthProviderId, callback: OAuthCallback): Promise<OAuthResult> {
    const provider = this.provider(id);
    const pending = callback.state ? await this.consumeState(callback.state) : null;
    if (
      !pending ||
      pending.provider !== id ||
      !callback.state ||
      !callback.cookieState ||
      !sameSecret(callback.state, callback.cookieState)
    ) {
      this.logger.warn({ msg: "oauth state rejected", provider: id });
      return { error: id === "oidc" ? "oauth_invalid_state" : "oauth_failed" };
    }
    if (callback.error !== undefined) {
      this.logger.warn({ msg: "oauth provider returned an error", provider: id });
      return { error: callback.error === "access_denied" ? "oauth_denied" : "oauth_failed" };
    }
    if (!callback.code) return { error: "oauth_failed" };

    const exchange = {
      code: callback.code,
      codeVerifier: pending.codeVerifier,
      redirectUri: this.redirectUri(id),
    };
    let user: UserProfile | null;
    try {
      if (provider.id === "oidc") {
        if (
          !pending.nonce ||
          (callback.iss !== undefined && callback.iss !== this.config.OIDC_ISSUER)
        )
          return { error: "oauth_failed" };
        const identity = await provider.verifiedIdentity(exchange, pending.nonce);
        user = await this.users.findOrLinkIdentity(identity);
      } else {
        const email = await provider.verifiedEmail(exchange);
        user = await this.users.findOrCreateByEmail(normalizeEmail(email), null);
      }
    } catch (error) {
      if (!(error instanceof OAuthError)) throw error;
      this.logger.warn({ msg: "oauth sign-in failed", provider: id, reason: error.reason });
      if (error.reason === "domain_not_allowed") return { error: "oauth_domain_not_allowed" };
      return {
        error: error.reason === "email_unverified" ? "oauth_email_unverified" : "oauth_failed",
      };
    }
    if (!user) return { error: "oauth_failed" };
    if (pending.invite) await this.users.acceptInvite(pending.invite, user.email);
    return { user, landing: pending.project ? `/p/${pending.project}` : "/" };
  }

  private provider(id: OAuthProviderId): SignInProvider {
    const provider = this.providers.get(id);
    if (!provider) throw new NotFoundError("Sign-in provider not configured");
    return provider;
  }

  private async consumeState(state: string): Promise<z.infer<typeof PendingSignIn> | null> {
    const raw = await this.redis.getdel(stateKey(state));
    if (raw === null) return null;
    try {
      const parsed = PendingSignIn.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
}
