import { NotFoundError } from "@virta/schema/errors";
import { describe, expect, it } from "vitest";
import { fakeProviders, type FakeAccounts } from "./fake-providers.fixtures";
import { GITHUB_AUTHORIZE_URL, GITHUB_TOKEN_URL, GithubStrategy } from "./github.strategy";
import { GOOGLE_AUTHORIZE_URL, GOOGLE_TOKEN_URL, GoogleStrategy } from "./google.strategy";
import { codeChallenge, OAuthError, type OAuthProvider } from "./oauth-provider";
import { OAuthController } from "./oauth.controller";
import { createOAuthProviders, OAuthService } from "./oauth.service";
import type { AuditService } from "../../audit/audit.service";
import type { Config } from "../../config/config";
import type { UsersService } from "../../users/users.service";
import type { RateLimiter } from "../rate-limiter";
import type { SessionService } from "../session.service";
import type { Redis } from "ioredis";

const client = { clientId: "client-id", clientSecret: "client-secret" };
const redirectUri = "http://localhost:3101/auth/oauth/x/callback";
const exchange = { code: "provider-code", codeVerifier: "v".repeat(43), redirectUri };

async function failure(promise: Promise<unknown>): Promise<OAuthError> {
  const error: unknown = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof OAuthError)) throw new Error("Expected an OAuthError");
  return error;
}

describe("PKCE", () => {
  it("derives S256 as unpadded base64url of the SHA-256 digest", () => {
    // SHA-256("abc") is the FIPS 180-2 test vector ba7816bf...f20015ad.
    expect(codeChallenge("abc")).toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
  });
});

describe.each([
  ["google", GOOGLE_AUTHORIZE_URL, GOOGLE_TOKEN_URL],
  ["github", GITHUB_AUTHORIZE_URL, GITHUB_TOKEN_URL],
] as const)("%s strategy", (id, authorizeUrl, tokenUrl) => {
  const build = (accounts: FakeAccounts) => {
    const fake = fakeProviders(() => accounts);
    const provider: OAuthProvider =
      id === "google"
        ? new GoogleStrategy(client, fake.fetch)
        : new GithubStrategy(client, fake.fetch);
    return { provider, calls: fake.calls };
  };
  const verified: FakeAccounts = {
    google: { email: "Ada@Example.com", email_verified: true },
    github: [
      { email: "other@example.com", primary: false, verified: true },
      { email: "Ada@Example.com", primary: true, verified: true },
    ],
  };

  it("builds an authorization URL with state and an S256 challenge", () => {
    const url = build(verified).provider.authorizationUrl({
      state: "the-state",
      codeChallenge: "the-challenge",
      redirectUri,
    });
    expect(`${url.origin}${url.pathname}`).toBe(authorizeUrl);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "client-id",
      redirect_uri: redirectUri,
      state: "the-state",
      code_challenge: "the-challenge",
      code_challenge_method: "S256",
    });
    expect(url.searchParams.has("client_secret")).toBe(false);
  });

  it("exchanges the code with the verifier and returns the verified email", async () => {
    const { provider, calls } = build(verified);
    expect(await provider.verifiedEmail(exchange)).toBe("Ada@Example.com");
    const token = calls.find((call) => call.url === tokenUrl);
    expect(token?.method).toBe("POST");
    expect(Object.fromEntries(new URLSearchParams(token?.body))).toMatchObject({
      code: "provider-code",
      code_verifier: exchange.codeVerifier,
      redirect_uri: redirectUri,
      client_id: "client-id",
      client_secret: "client-secret",
    });
  });

  it("rejects an unverified email", async () => {
    const { provider } = build({
      google: { email: "ada@example.com", email_verified: false },
      github: [{ email: "ada@example.com", primary: true, verified: false }],
    });
    expect((await failure(provider.verifiedEmail(exchange))).reason).toBe("email_unverified");
  });

  it("rejects an account without an email", async () => {
    const { provider } = build({ google: {}, github: [] });
    expect((await failure(provider.verifiedEmail(exchange))).reason).toBe("email_unverified");
  });

  it("reports a refused code as a provider error without leaking it", async () => {
    const { provider } = build(verified);
    const error = await failure(provider.verifiedEmail({ ...exchange, code: "wrong-code" }));
    expect(error.reason).toBe("provider_error");
    expect(error.message).not.toContain("wrong-code");
  });

  it("reports a failing token endpoint as a provider error", async () => {
    const { provider } = build({ ...verified, tokenStatus: 500 });
    const error = await failure(provider.verifiedEmail(exchange));
    expect(error.reason).toBe("provider_error");
    expect(error.message).toMatch(/answered 500/);
  });

  it("reports an unreachable provider as a provider error", async () => {
    const provider =
      id === "google"
        ? new GoogleStrategy(client, () => Promise.reject(new TypeError("fetch failed")))
        : new GithubStrategy(client, () => Promise.reject(new TypeError("fetch failed")));
    expect((await failure(provider.verifiedEmail(exchange))).reason).toBe("provider_error");
  });
});

describe("github strategy", () => {
  it("ignores verified secondary emails when the primary one is unverified", async () => {
    const { fetch } = fakeProviders(() => ({
      github: [
        { email: "primary@example.com", primary: true, verified: false },
        { email: "secondary@example.com", primary: false, verified: true },
      ],
    }));
    const error = await failure(new GithubStrategy(client, fetch).verifiedEmail(exchange));
    expect(error.reason).toBe("email_unverified");
  });
});

describe("createOAuthProviders", () => {
  const { fetch } = fakeProviders(() => ({}));
  const ids = (config: Partial<Config>) => [
    ...createOAuthProviders(config as Config, fetch).keys(),
  ];

  it("enables only providers with both credentials configured", () => {
    expect(ids({})).toEqual([]);
    expect(ids({ GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" })).toEqual(["github"]);
    expect(
      ids({
        GOOGLE_CLIENT_ID: "id",
        GOOGLE_CLIENT_SECRET: "secret",
        GITHUB_CLIENT_ID: "id",
        GITHUB_CLIENT_SECRET: "secret",
      }),
    ).toEqual(["google", "github"]);
  });
});

describe("GET /auth/providers", () => {
  const { fetch } = fakeProviders(() => ({}));
  const controllerFor = (config: Partial<Config>) => {
    const service = new OAuthService(
      {} as Redis,
      config as Config,
      createOAuthProviders(config as Config, fetch),
      {} as RateLimiter,
      {} as UsersService,
    );
    return {
      service,
      controller: new OAuthController(
        service,
        {} as SessionService,
        config as Config,
        {} as AuditService,
      ),
    };
  };

  it("lists email plus only the configured OAuth providers", () => {
    expect(controllerFor({}).controller.providers()).toEqual(["email"]);
    expect(
      controllerFor({
        GITHUB_CLIENT_ID: "id",
        GITHUB_CLIENT_SECRET: "secret",
      }).controller.providers(),
    ).toEqual(["email", "github"]);
  });

  it("answers not_found when starting an unconfigured provider", async () => {
    const { service } = controllerFor({ GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" });
    await expect(service.start("google", "10.0.0.1")).rejects.toBeInstanceOf(NotFoundError);
  });
});
