import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { codeChallenge, type OAuthFetch } from "./oauth-provider";
import { OAuthController } from "./oauth.controller";
import { createOAuthProviders, OAuthService } from "./oauth.service";
import type { AuditService } from "../../audit/audit.service";
import type { Config } from "../../config/config";
import type { UsersService } from "../../users/users.service";
import type { RateLimiter } from "../rate-limiter";
import type { SessionService } from "../session.service";
import type { Request, Response as ExpressResponse } from "express";
import type { Redis } from "ioredis";

const issuer = "https://auth.example.com/application/o/virta/";
const clientId = "client";
const config = {
  OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: clientId,
  OIDC_CLIENT_SECRET: "secret",
  OIDC_SCOPES: "openid email profile",
  OIDC_ALLOWED_DOMAINS: ["example.com"],
  OIDC_DISPLAY_NAME: "Authentik",
  AUTH_MAGIC_LINK: true,
  OAUTH_STATE_TTL_SECONDS: 600,
  API_URL: "https://app.example.com/api",
  WEB_URL: "https://app.example.com",
  SESSION_COOKIE_SECURE: true,
} as Config;
const redirectUri = config.API_URL + "/auth/oauth/oidc/callback";
let keys: Awaited<ReturnType<typeof generateKeyPair>>;
beforeAll(async () => {
  keys = await generateKeyPair("RS256");
});

/** Exercise the controller, Redis state consumption, discovery, PKCE and JWT verification together. */
async function flow({
  claims = {},
  forged = false,
  info,
  post = false,
}: {
  claims?: JWTPayload;
  forged?: boolean;
  info?: JWTPayload;
  post?: boolean;
} = {}) {
  const values = new Map<string, string>();
  const redis = {
    set: (key: string, value: string) => values.set(key, value),
    getdel: (key: string) => {
      const value = values.get(key);
      values.delete(key);
      return value ?? null;
    },
  };
  const id = randomUUID();
  const link = vi.fn().mockResolvedValue({ id, email: "ada@example.com" });
  const acceptInvite = vi.fn().mockResolvedValue(true);
  const signIn = vi.fn();
  const audit = vi.fn();
  let nonce = "";
  let challenge = "";
  let exchanged = false;
  const provider: OAuthFetch = async (input, init) => {
    switch (input instanceof Request ? input.url : input.toString()) {
      case issuer + ".well-known/openid-configuration":
        return Response.json({
          issuer,
          authorization_endpoint: issuer + "authorize",
          token_endpoint: issuer + "token",
          jwks_uri: issuer + "keys",
          userinfo_endpoint: issuer + "userinfo",
          token_endpoint_auth_methods_supported: [
            post ? "client_secret_post" : "client_secret_basic",
          ],
        });
      case issuer + "keys":
        return Response.json({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "key1" }] });
      case issuer + "token": {
        exchanged = true;
        const body = init?.body;
        if (
          !(body instanceof URLSearchParams) ||
          body.get("code") !== "code" ||
          body.get("redirect_uri") !== redirectUri ||
          codeChallenge(body.get("code_verifier") ?? "") !== challenge ||
          (post
            ? body.get("client_secret") !== "secret" || body.get("client_id") !== clientId
            : new Headers(init?.headers).get("authorization") !==
              "Basic " + Buffer.from("client:secret").toString("base64"))
        )
          return Response.json({}, { status: 400 });
        const now = Math.floor(Date.now() / 1000);
        const token = await new SignJWT({
          iss: issuer,
          aud: clientId,
          sub: "subject",
          iat: now,
          exp: now + 120,
          nonce,
          ...(info ? {} : { email: "Ada@Example.com", email_verified: true }),
          ...claims,
        })
          .setProtectedHeader({ alg: "RS256", kid: "key1" })
          .sign(forged ? (await generateKeyPair("RS256")).privateKey : keys.privateKey);
        return Response.json({ id_token: token, access_token: "access" });
      }
      case issuer + "userinfo":
        return Response.json(info);
      default:
        throw new Error("Unexpected request");
    }
  };
  const service = new OAuthService(
    redis as unknown as Redis,
    config,
    createOAuthProviders(config, provider),
    { hit: vi.fn() } as unknown as RateLimiter,
    { findOrLinkIdentity: link, acceptInvite } as unknown as UsersService,
  );
  const controller = new OAuthController(service, { signIn } as unknown as SessionService, config, {
    recordOidcLogin: audit,
  } as unknown as AuditService);
  const invite = randomUUID();
  const project = randomUUID();
  const cookie = vi.fn();
  const redirect = vi.fn();
  const response = {
    cookie,
    redirect,
    clearCookie: vi.fn(),
    setHeader: vi.fn(),
  } as unknown as ExpressResponse;
  await controller.start("oidc", { invite, project }, { ip: "127.0.0.1" } as Request, response);
  const url = new URL(String(redirect.mock.calls[0]?.[1]));
  expect(url.pathname).toBe("/application/o/virta/authorize");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    code_challenge_method: "S256",
  });
  nonce = url.searchParams.get("nonce") ?? "";
  challenge = url.searchParams.get("code_challenge") ?? "";
  const state = url.searchParams.get("state") ?? "";
  expect(nonce).toMatch(/^[\w-]{43}$/);
  expect(nonce).not.toBe(state);
  expect(cookie).toHaveBeenCalledWith(
    "__Host-virta_oauth_state",
    state,
    expect.objectContaining({ httpOnly: true, maxAge: 600000 }),
  );
  async function callback(params: Record<string, string> = { code: "code" }, browserState = state) {
    await controller.callback(
      "oidc",
      { state, ...params },
      { headers: { cookie: "__Host-virta_oauth_state=" + browserState } } as Request,
      response,
    );
    return redirect.mock.lastCall?.[1] as string;
  }
  return {
    callback,
    link,
    signIn,
    audit,
    acceptInvite,
    id,
    invite,
    project,
    controller,
    exchanged: () => exchanged,
  };
}

describe("OIDC callback", () => {
  it("links a verified identity, resumes invitations, audits and issues one session", async () => {
    const f = await flow();
    expect(f.controller.loginConfig()).toEqual({
      methods: ["email", "oidc"],
      oidcDisplayName: "Authentik",
    });
    expect(await f.callback()).toBe(config.WEB_URL + "/p/" + f.project);
    expect(f.link).toHaveBeenCalledWith({ issuer, subject: "subject", email: "ada@example.com" });
    expect(f.acceptInvite).toHaveBeenCalledWith(f.invite, "ada@example.com");
    expect(f.audit).toHaveBeenCalledWith(f.id);
    expect(await f.callback()).toContain("authError=oauth_invalid_state");
    expect(f.signIn).toHaveBeenCalledTimes(1);
  });
  it("supports client_secret_post and a subject-bound UserInfo email", async () => {
    const f = await flow({ post: true, info: { sub: "subject", email: "ada@example.com" } });
    expect(await f.callback()).toBe(config.WEB_URL + "/p/" + f.project);
  });
  it.each([
    [{ claims: { email_verified: false } }, "oauth_email_unverified"],
    [{ claims: { email: "ada@other.example" } }, "oauth_domain_not_allowed"],
    [{ claims: { iss: "https://other.example/" } }, "oauth_failed"],
    [{ claims: { aud: "other-client" } }, "oauth_failed"],
    [
      { claims: { aud: [clientId, "other-client"] as string[], azp: "other-client" } },
      "oauth_failed",
    ],
    [{ claims: { nonce: "wrong" } }, "oauth_failed"],
    [{ claims: { exp: 1 } }, "oauth_failed"],
    [{ forged: true }, "oauth_failed"],
    [{ info: { sub: "wrong", email: "ada@example.com" } }, "oauth_failed"],
  ] as const)("rejects %o before linking", async (options, error) => {
    const f = await flow(options);
    expect(await f.callback()).toBe(config.WEB_URL + "/login?authError=" + error);
    expect(f.link).not.toHaveBeenCalled();
    expect(f.signIn).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });
  it("rejects state from another browser and maps denied consent without exchanging codes", async () => {
    const f = await flow();
    expect(await f.callback({ code: "code" }, "other")).toContain("authError=oauth_invalid_state");
    expect(f.exchanged()).toBe(false);
    const denied = await flow();
    expect(await denied.callback({ error: "access_denied" })).toContain("authError=oauth_denied");
    expect(denied.exchanged()).toBe(false);
  });
});
