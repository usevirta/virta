import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  DEFAULT_MCP_SCOPES,
  requiresOptIn,
  MCP_SCOPES,
  can,
  effectiveScopes,
  isMcpScope,
  resolveProjectRole,
  withImpliedScopes,
  type McpScope,
} from "@virta/schema";
import {
  oauthClients,
  oauthGrants,
  oauthTokens,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { ForbiddenError, NotFoundError } from "@virta/schema/errors";
import {
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_CODE_TTL_SECONDS,
  OAUTH_REFRESH_TOKEN_TTL_SECONDS,
  OAUTH_REQUEST_TTL_SECONDS,
  PKCE_S256_CHALLENGE_PATTERN,
  canonicalResourceUrl,
  generateOAuthSecret,
  hashOAuthSecret,
  mcpResourceUrl,
  randomOAuthHandle,
  verifyPkceS256,
} from "@virta/schema/oauth";
import { and, desc, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import { z } from "zod";
import { AccessEventsService } from "../access/access-events.service";
import { AuditService } from "../audit/audit.service";
import { RateLimiter } from "../auth/rate-limiter";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { lockWorkspaceAsMember, memberRole, type Tx } from "../workspaces/access";
import {
  CLIENT_METADATA_RESOLVER,
  isAllowedRedirectUri,
  isLoopbackUrl,
  redirectUriMatches,
  type ClientMetadata,
  type ClientMetadataResolver,
} from "./client-metadata";
import { OAuthProtocolError } from "./oauth-errors";
import type { Redis } from "ioredis";

/** Authorization requests one IP may start per window (each may fetch a client document). */
const AUTHORIZE_IP_LIMIT = 60;
const AUTHORIZE_WINDOW_SECONDS = 15 * 60;
/** Dynamic client registrations one IP may make per window. */
const REGISTER_IP_LIMIT = 10;
const REGISTER_WINDOW_SECONDS = 60 * 60;
/** A registered client unused for this long expires; each use pushes the expiry forward. */
const REGISTRATION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
/** Expired registrations deleted per registration: cleanup keeps pace with the insert limit. */
const EXPIRED_REGISTRATIONS_PER_SWEEP = 100;
export const REGISTERED_CLIENT_PREFIX = "vcl_";
/** A spent code is remembered this long, so a replay can be recognised (RFC 6749 §4.1.2). */
const SPENT_CODE_TTL_SECONDS = 10 * 60;

const PendingRequest = z.object({
  clientId: z.string(),
  clientName: z.string(),
  redirectUri: z.string(),
  codeChallenge: z.string(),
  state: z.string().nullable(),
  scopes: z.array(z.string()),
  resource: z.string(),
});
type PendingRequest = z.infer<typeof PendingRequest>;

const IssuedCode = z.object({
  grantId: z.string(),
  clientId: z.string(),
  redirectUri: z.string(),
  codeChallenge: z.string(),
  resource: z.string(),
});

/**
 * Takes a live code and records it as spent in one step: of two concurrent exchanges exactly one
 * gets the code, and the other always finds the spent record. Returns the code's record or nil.
 */
const CONSUME_CODE = `
local issued = redis.call('GET', KEYS[1])
if not issued then return false end
redis.call('DEL', KEYS[1])
redis.call('SET', KEYS[2], issued, 'EX', ARGV[1])
return issued
`;

/** Dynamic Client Registration request (RFC 7591): public clients using the code flow only. */
const RegistrationRequest = z.object({
  redirect_uris: z.array(z.string().max(2048)).min(1).max(10),
  client_name: z.string().trim().min(1).max(120).optional(),
  token_endpoint_auth_method: z.literal("none").optional(),
  grant_types: z
    .array(z.enum(["authorization_code", "refresh_token"]))
    .refine((types) => types.includes("authorization_code"))
    .optional(),
  response_types: z.array(z.literal("code")).min(1).optional(),
});

export type RegistrationResponse = {
  client_id: string;
  client_id_issued_at: number;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: "none";
};

const param = z.string().max(4096).optional();

/** Query of the authorization endpoint; repeated parameters fail (arrays are not strings). */
export const AuthorizeQuery = z.object({
  response_type: param,
  client_id: param,
  redirect_uri: param,
  code_challenge: param,
  code_challenge_method: param,
  state: z.string().max(1024).optional(),
  scope: param,
  resource: param,
});
export type AuthorizeQuery = z.infer<typeof AuthorizeQuery>;

const TokenRequest = z.discriminatedUnion("grant_type", [
  z.object({
    grant_type: z.literal("authorization_code"),
    code: z.string().max(256),
    code_verifier: z.string().max(256).optional(),
    redirect_uri: z.string().max(4096),
    client_id: z.string().max(4096),
    resource: param,
  }),
  z.object({
    grant_type: z.literal("refresh_token"),
    refresh_token: z.string().max(256),
    client_id: z.string().max(4096),
    scope: param,
    resource: param,
  }),
]);

const RevokeRequest = z.object({
  token: z.string().max(256),
  token_type_hint: param,
  client_id: z.string().max(4096),
});

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

/** What the consent screen shows about a pending authorization request. */
export type AuthorizationRequestDto = {
  clientId: string;
  clientName: string;
  /**
   * The client is identified by a metadata document at its own URL; false for a dynamically
   * registered client, whose name is whatever it registered.
   */
  verified: boolean;
  redirectUri: string;
  /** The redirect goes to this machine: anyone can claim such a client's name. */
  localRedirect: boolean;
  scopes: McpScope[];
};

export type OAuthGrantDto = {
  id: string;
  clientId: string;
  clientName: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
};

/** Where the authorization endpoint sends the browser next. */
export type AuthorizeOutcome = { location: string };

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const requestKey = (id: string) => `oauth:request:${digest(id)}`;
const codeKey = (code: string) => `oauth:code:${digest(code)}`;
const spentCodeKey = (code: string) => `oauth:code-spent:${digest(code)}`;

type CodePresentation = {
  code_verifier?: string | undefined;
  redirect_uri: string;
  client_id: string;
};

/** The token request carries every binding of the code: client, redirect URI, PKCE verifier. */
function presentsCode(issued: z.infer<typeof IssuedCode>, request: CodePresentation): boolean {
  return (
    issued.clientId === request.client_id &&
    issued.redirectUri === request.redirect_uri &&
    request.code_verifier !== undefined &&
    verifyPkceS256(request.code_verifier, issued.codeChallenge)
  );
}

/** A dynamically registered client: its name and callbacks are whatever it registered. */
const isRegisteredClient = (clientId: string) => clientId.startsWith(REGISTERED_CLIENT_PREFIX);

/** Requested scopes, with the implied `read`; read only when none are named. */
function parseScopes(value: string | undefined): McpScope[] | null {
  if (value === undefined || value.trim() === "") return [...DEFAULT_MCP_SCOPES];
  const requested = value.trim().split(/\s+/);
  if (!requested.every(isMcpScope)) return null;
  return withImpliedScopes(requested);
}

/**
 * OAuth 2.1 authorization server for MCP clients (12 · MCP server): authorization code with PKCE
 * (S256 only), clients identified by metadata documents, consent in the web app, resource-bound
 * opaque tokens, rotating refresh tokens, revocation.
 */
@Injectable()
export class OAuthServerService {
  readonly issuer: string;
  readonly resource: string;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(CLIENT_METADATA_RESOLVER) private readonly clients: ClientMetadataResolver,
    @Inject(AccessEventsService) private readonly access: AccessEventsService,
  ) {
    this.issuer = config.API_URL.replace(/\/+$/, "");
    this.resource = mcpResourceUrl(config.MCP_URL);
  }

  /** Authorization server metadata (RFC 8414). */
  metadata() {
    return {
      issuer: this.issuer,
      authorization_endpoint: `${this.issuer}/oauth/authorize`,
      token_endpoint: `${this.issuer}/oauth/token`,
      revocation_endpoint: `${this.issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [...MCP_SCOPES],
      registration_endpoint: `${this.issuer}/oauth/register`,
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  }

  /**
   * Validates an authorization request and parks it for the consent screen. Errors before the
   * client and its redirect URI are known go to the web app, never to an unverified URI.
   */
  async authorize(query: AuthorizeQuery, ip: string): Promise<AuthorizeOutcome> {
    await this.limiter.hit({
      key: `oauth-authorize:ip:${ip}`,
      limit: AUTHORIZE_IP_LIMIT,
      windowSeconds: AUTHORIZE_WINDOW_SECONDS,
    });
    const consent = (params: Record<string, string>) => {
      const url = new URL("/oauth/consent", this.config.WEB_URL);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      return { location: url.toString() };
    };
    if (query.client_id === undefined) return consent({ error: "invalid_client" });
    let client;
    try {
      client = await this.resolveClient(query.client_id);
    } catch (error) {
      if (error instanceof OAuthProtocolError) return consent({ error: error.error });
      throw error;
    }
    const redirectUri = query.redirect_uri;
    // Exact match against the registered URIs, any port on a loopback one.
    if (
      redirectUri === undefined ||
      !client.redirectUris.some((registered) => redirectUriMatches(registered, redirectUri))
    ) {
      return consent({ error: "invalid_redirect_uri" });
    }
    // Anyone can register a client with any https callback: errors before the user's consent
    // stay on Virta's own page for such clients, so the endpoint is never an open redirect.
    const registered = isRegisteredClient(client.clientId);
    const fail = (error: string, description: string) =>
      registered
        ? consent({ error })
        : {
            location: this.redirectWith(redirectUri, {
              error,
              error_description: description,
              ...(query.state === undefined ? {} : { state: query.state }),
            }),
          };
    if (query.response_type !== "code") {
      return fail("unsupported_response_type", "response_type must be code");
    }
    if (query.code_challenge === undefined) {
      return fail("invalid_request", "code_challenge is required");
    }
    if (query.code_challenge_method !== "S256") {
      return fail("invalid_request", "code_challenge_method must be S256");
    }
    if (!PKCE_S256_CHALLENGE_PATTERN.test(query.code_challenge)) {
      return fail("invalid_request", "Malformed code_challenge");
    }
    if (query.resource === undefined || canonicalResourceUrl(query.resource) !== this.resource) {
      return fail("invalid_target", "resource must be this MCP server");
    }
    const scopes = parseScopes(query.scope);
    if (scopes === null) return fail("invalid_scope", "Unknown scope");

    const id = randomOAuthHandle();
    const pending: PendingRequest = {
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      codeChallenge: query.code_challenge,
      state: query.state ?? null,
      scopes,
      resource: this.resource,
    };
    await this.redis.set(requestKey(id), JSON.stringify(pending), "EX", OAUTH_REQUEST_TTL_SECONDS);
    return consent({ request: id });
  }

  async describeRequest(id: string): Promise<AuthorizationRequestDto> {
    const pending = await this.readRequest(id);
    return {
      clientId: pending.clientId,
      clientName: pending.clientName,
      verified: !isRegisteredClient(pending.clientId),
      redirectUri: pending.redirectUri,
      localRedirect: isLoopbackUrl(new URL(pending.redirectUri)),
      // `read` is always part of the request (implied); the screen lists it.
      scopes: withImpliedScopes(pending.scopes),
    };
  }

  /**
   * Dynamic Client Registration (RFC 7591), next to metadata documents for clients that only
   * register: public clients, https or loopback redirect URIs, limited per IP, expiring unused.
   */
  async register(body: unknown, ip: string): Promise<RegistrationResponse> {
    await this.limiter.hit({
      key: `oauth-register:ip:${ip}`,
      limit: REGISTER_IP_LIMIT,
      windowSeconds: REGISTER_WINDOW_SECONDS,
    });
    // The body's size was bounded while it was read (registration-body.ts).
    await this.deleteExpiredRegistrations();
    const parsed = RegistrationRequest.safeParse(body);
    if (!parsed.success) {
      throw new OAuthProtocolError("invalid_client_metadata", "Unsupported client metadata");
    }
    const { redirect_uris: redirectUris } = parsed.data;
    if (!redirectUris.every(isAllowedRedirectUri)) {
      throw new OAuthProtocolError(
        "invalid_redirect_uri",
        "Redirect URIs must use https, or http on a loopback host",
      );
    }
    const clientName = parsed.data.client_name ?? "MCP client";
    const clientId = `${REGISTERED_CLIENT_PREFIX}${randomOAuthHandle()}`;
    const now = new Date();
    await this.db.insert(oauthClients).values({
      clientId,
      clientName,
      redirectUris,
      createdAt: now,
      expiresAt: new Date(now.getTime() + REGISTRATION_TTL_MS),
    });
    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(now.getTime() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  /**
   * The user's consent: creates the grant for the chosen workspace (replacing an earlier grant of
   * the same client there) with the requested scopes the user's role allows, and issues a code.
   */
  async approve(
    id: string,
    userId: string,
    workspaceId: string,
    approved: readonly McpScope[] = [],
  ): Promise<{ redirectTo: string }> {
    const pending = await this.readRequest(id);
    const { grantId, replaced } = await this.db.transaction(async (tx) => {
      const { role } = await lockWorkspaceAsMember(tx, workspaceId, userId);
      const effective = resolveProjectRole(role, null, null);
      if (effective === null || !can(effective, "connectGitAndTokens")) {
        throw new ForbiddenError("Your role cannot connect agents");
      }
      const scopes = effectiveScopes(pending.scopes, role).filter(
        (scope) => !requiresOptIn(scope) || approved.includes(scope),
      );
      const replaced = await this.revokeClientGrants(tx, workspaceId, userId, pending.clientId);
      const [grant] = await tx
        .insert(oauthGrants)
        .values({
          userId,
          workspaceId,
          clientId: pending.clientId,
          clientName: pending.clientName,
          scopes,
          resource: pending.resource,
        })
        .returning({ id: oauthGrants.id });
      if (!grant) throw new Error("Grant insert returned no row");
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind: "user",
          action: "agent.token_create",
          target: grant.id,
          meta: { kind: "oauth", clientId: pending.clientId, name: pending.clientName, scopes },
        },
        tx,
      );
      // Single use: a concurrent approval of the same request rolls this one back.
      if ((await this.redis.getdel(requestKey(id))) === null) {
        throw new NotFoundError("Authorization request expired");
      }
      return { grantId: grant.id, replaced };
    });
    if (replaced) await this.access.changed({ workspaceId, userId });
    const code = randomOAuthHandle();
    const issued: z.infer<typeof IssuedCode> = {
      grantId,
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      resource: pending.resource,
    };
    await this.redis.set(codeKey(code), JSON.stringify(issued), "EX", OAUTH_CODE_TTL_SECONDS);
    return {
      redirectTo: this.redirectWith(pending.redirectUri, {
        code,
        ...(pending.state === null ? {} : { state: pending.state }),
      }),
    };
  }

  async deny(id: string): Promise<{ redirectTo: string }> {
    const pending = await this.readRequest(id);
    await this.redis.del(requestKey(id));
    return {
      redirectTo: this.redirectWith(pending.redirectUri, {
        error: "access_denied",
        error_description: "The user denied the request",
        ...(pending.state === null ? {} : { state: pending.state }),
      }),
    };
  }

  /** Token endpoint (authorization code and refresh token grants). */
  async token(body: unknown): Promise<TokenResponse> {
    const parsed = TokenRequest.safeParse(body);
    if (!parsed.success) {
      const grantType = (body as { grant_type?: unknown } | null)?.grant_type;
      if (
        typeof grantType === "string" &&
        !["authorization_code", "refresh_token"].includes(grantType)
      ) {
        throw new OAuthProtocolError("unsupported_grant_type", "Unsupported grant_type");
      }
      throw new OAuthProtocolError("invalid_request", "Malformed token request");
    }
    const request = parsed.data;
    if (
      request.resource !== undefined &&
      canonicalResourceUrl(request.resource) !== this.resource
    ) {
      throw new OAuthProtocolError("invalid_target", "resource must be this MCP server");
    }
    return request.grant_type === "authorization_code"
      ? this.exchangeCode(request)
      : this.refresh(request);
  }

  private async exchangeCode(request: {
    code: string;
    code_verifier?: string | undefined;
    redirect_uri: string;
    client_id: string;
  }): Promise<TokenResponse> {
    // Consumed on first presentation, even a failed one: a code cannot be tried twice. Taking
    // it and recording it as spent is one atomic step.
    const raw = (await this.redis.eval(
      CONSUME_CODE,
      2,
      codeKey(request.code),
      spentCodeKey(request.code),
      SPENT_CODE_TTL_SECONDS,
    )) as string | null;
    if (raw === null) {
      await this.onCodeReplay(request);
      throw new OAuthProtocolError("invalid_grant", "Invalid authorization code");
    }
    const issued = IssuedCode.parse(JSON.parse(raw));
    if (!presentsCode(issued, request)) {
      throw new OAuthProtocolError("invalid_grant", "Invalid authorization code");
    }
    const grant = await this.liveGrant(issued.grantId);
    if (!grant) throw new OAuthProtocolError("invalid_grant", "Authorization revoked");
    await this.touchRegisteredClient(issued.clientId);
    return this.issueTokens(this.db, grant.id, grant.scopes, grant.scopes, grant.role);
  }

  /**
   * A spent code presented again with all its bindings (client, redirect URI, PKCE verifier):
   * the first exchange may have been an attacker's, so every token issued from it is revoked
   * (RFC 6749 §4.1.2). The grant was created for that code alone, so revoking it ends exactly
   * that token family. A replay that fails the bindings proves nothing and revokes nothing.
   */
  private async onCodeReplay(request: CodePresentation & { code: string }): Promise<void> {
    const raw = await this.redis.get(spentCodeKey(request.code));
    if (raw === null) return;
    const spent = IssuedCode.parse(JSON.parse(raw));
    if (!presentsCode(spent, request)) return;
    await this.revokeGrant(
      spent.grantId,
      { actorId: spent.grantId, actorKind: "agent" },
      "authorization_code_reuse",
    );
  }

  private async refresh(request: {
    refresh_token: string;
    client_id: string;
    scope?: string | undefined;
  }): Promise<TokenResponse> {
    const now = new Date();
    const [token] = await this.db
      .select({
        id: oauthTokens.id,
        grantId: oauthTokens.grantId,
        usedAt: oauthTokens.usedAt,
        scopes: oauthTokens.scopes,
      })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .where(
        and(
          eq(oauthTokens.hash, hashOAuthSecret(request.refresh_token)),
          eq(oauthTokens.kind, "refresh"),
          gt(oauthTokens.expiresAt, now),
          eq(oauthGrants.clientId, request.client_id),
          isNull(oauthGrants.revokedAt),
        ),
      );
    if (!token) throw new OAuthProtocolError("invalid_grant", "Invalid refresh token");
    const grant = await this.liveGrant(token.grantId);
    if (!grant) throw new OAuthProtocolError("invalid_grant", "Authorization revoked");
    // The refresh token keeps its scopes (RFC 6749 §6); the new access token may be narrower.
    const familyScopes = withImpliedScopes(
      token.scopes.filter((scope) => grant.scopes.includes(scope)),
    );
    let accessScopes: McpScope[] = familyScopes;
    if (request.scope !== undefined) {
      const asked = parseScopes(request.scope);
      if (asked === null || !asked.every((scope) => familyScopes.includes(scope))) {
        throw new OAuthProtocolError("invalid_scope", "Scope exceeds the authorization");
      }
      accessScopes = asked;
    }
    const rotated = await this.db.transaction(async (tx) => {
      const [consumed] = await tx
        .update(oauthTokens)
        .set({ usedAt: now })
        .where(and(eq(oauthTokens.id, token.id), isNull(oauthTokens.usedAt)))
        .returning({ id: oauthTokens.id });
      if (!consumed) return null;
      return this.issueTokens(tx, grant.id, accessScopes, familyScopes, grant.role);
    });
    if (rotated) {
      await this.touchRegisteredClient(request.client_id);
      return rotated;
    }
    // A refresh token presented twice was copied: end the whole authorization.
    await this.revokeGrant(
      grant.id,
      { actorId: grant.id, actorKind: "agent" },
      "refresh_token_reuse",
    );
    throw new OAuthProtocolError("invalid_grant", "Refresh token already used");
  }

  /** Revocation endpoint (RFC 7009): either token ends the whole authorization. */
  async revokeToken(body: unknown): Promise<void> {
    const parsed = RevokeRequest.safeParse(body);
    if (!parsed.success) throw new OAuthProtocolError("invalid_request", "Malformed request");
    const [token] = await this.db
      .select({ grantId: oauthTokens.grantId })
      .from(oauthTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
      .where(
        and(
          eq(oauthTokens.hash, hashOAuthSecret(parsed.data.token)),
          eq(oauthGrants.clientId, parsed.data.client_id),
        ),
      );
    if (token) {
      await this.revokeGrant(
        token.grantId,
        { actorId: token.grantId, actorKind: "agent" },
        "client",
      );
    }
  }

  async listGrants(workspaceId: string, userId: string): Promise<OAuthGrantDto[]> {
    if ((await memberRole(this.db, workspaceId, userId)) === null) {
      throw new ForbiddenError("Not a member of this workspace");
    }
    return this.db
      .select({
        id: oauthGrants.id,
        clientId: oauthGrants.clientId,
        clientName: oauthGrants.clientName,
        scopes: oauthGrants.scopes,
        createdAt: oauthGrants.createdAt,
        lastUsedAt: oauthGrants.lastUsedAt,
      })
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.workspaceId, workspaceId),
          eq(oauthGrants.userId, userId),
          isNull(oauthGrants.revokedAt),
        ),
      )
      .orderBy(desc(oauthGrants.createdAt), desc(oauthGrants.id));
  }

  /** Disconnects a client: its tokens stop working on the next request. */
  async disconnect(workspaceId: string, userId: string, grantId: string): Promise<void> {
    if ((await memberRole(this.db, workspaceId, userId)) === null) {
      throw new ForbiddenError("Not a member of this workspace");
    }
    const [grant] = await this.db
      .select({ id: oauthGrants.id })
      .from(oauthGrants)
      .where(
        and(
          eq(oauthGrants.id, grantId),
          eq(oauthGrants.workspaceId, workspaceId),
          eq(oauthGrants.userId, userId),
          isNull(oauthGrants.revokedAt),
        ),
      );
    if (!grant) throw new NotFoundError("No such client");
    const revoked = await this.revokeGrant(
      grant.id,
      { actorId: userId, actorKind: "user" },
      "user",
    );
    if (!revoked) throw new NotFoundError("No such client");
  }

  private async readRequest(id: string): Promise<PendingRequest> {
    const raw = await this.redis.get(requestKey(id));
    if (raw === null) throw new NotFoundError("Authorization request expired");
    return PendingRequest.parse(JSON.parse(raw));
  }

  /** The grant if it is not revoked and its user is still a member, with the current role. */
  private async liveGrant(grantId: string) {
    const [grant] = await this.db
      .select({ id: oauthGrants.id, scopes: oauthGrants.scopes, role: workspaceMembers.role })
      .from(oauthGrants)
      .innerJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, oauthGrants.workspaceId),
          eq(workspaceMembers.userId, oauthGrants.userId),
        ),
      )
      .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)));
    return grant;
  }

  /**
   * Issues an access token for `accessScopes` and a refresh token for `refreshScopes`; each row
   * keeps its own scopes, which verification intersects with the grant and the current role.
   */
  private async issueTokens(
    executor: Pick<Db, "insert">,
    grantId: string,
    accessScopes: readonly string[],
    refreshScopes: readonly string[],
    role: Parameters<typeof effectiveScopes>[1],
  ): Promise<TokenResponse> {
    const access = generateOAuthSecret("access");
    const refresh = generateOAuthSecret("refresh");
    const now = Date.now();
    await executor.insert(oauthTokens).values([
      {
        grantId,
        kind: "access",
        hash: access.hash,
        scopes: withImpliedScopes(accessScopes),
        expiresAt: new Date(now + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000),
      },
      {
        grantId,
        kind: "refresh",
        hash: refresh.hash,
        scopes: withImpliedScopes(refreshScopes),
        expiresAt: new Date(now + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000),
      },
    ]);
    return {
      access_token: access.secret,
      token_type: "Bearer",
      expires_in: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refresh.secret,
      scope: effectiveScopes(accessScopes, role).join(" "),
    };
  }

  /** A client by id: a metadata document URL, or a live dynamic registration. */
  private async resolveClient(clientId: string): Promise<ClientMetadata> {
    if (!isRegisteredClient(clientId)) return this.clients.resolve(clientId);
    const [client] = await this.db
      .select({
        clientId: oauthClients.clientId,
        clientName: oauthClients.clientName,
        redirectUris: oauthClients.redirectUris,
      })
      .from(oauthClients)
      .where(and(eq(oauthClients.clientId, clientId), gt(oauthClients.expiresAt, new Date())));
    if (!client) throw new OAuthProtocolError("invalid_client", "Unknown or expired client");
    return client;
  }

  /**
   * Deletes expired registrations, a bounded batch at a time; run on each registration, so the
   * table never outgrows what the per-IP limit lets in.
   */
  private async deleteExpiredRegistrations(): Promise<void> {
    const expired = this.db
      .select({ id: oauthClients.id })
      .from(oauthClients)
      .where(lte(oauthClients.expiresAt, new Date()))
      .limit(EXPIRED_REGISTRATIONS_PER_SWEEP);
    await this.db.delete(oauthClients).where(inArray(oauthClients.id, expired));
  }

  /** Keeps a dynamically registered client alive while it is used. */
  private async touchRegisteredClient(clientId: string): Promise<void> {
    if (!isRegisteredClient(clientId)) return;
    await this.db
      .update(oauthClients)
      .set({ expiresAt: new Date(Date.now() + REGISTRATION_TTL_MS) })
      .where(eq(oauthClients.clientId, clientId));
  }

  private async revokeClientGrants(tx: Tx, workspaceId: string, userId: string, clientId: string) {
    const revoked = await tx
      .update(oauthGrants)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(oauthGrants.workspaceId, workspaceId),
          eq(oauthGrants.userId, userId),
          eq(oauthGrants.clientId, clientId),
          isNull(oauthGrants.revokedAt),
        ),
      )
      .returning({ id: oauthGrants.id, clientName: oauthGrants.clientName });
    for (const grant of revoked) {
      await this.audit.record(
        {
          workspaceId,
          actorId: userId,
          actorKind: "user",
          action: "agent.token_revoke",
          target: grant.id,
          meta: { kind: "oauth", clientId, name: grant.clientName, reason: "replaced" },
        },
        tx,
      );
    }
    return revoked.length > 0;
  }

  private async revokeGrant(
    grantId: string,
    actor: { actorId: string; actorKind: "user" | "agent" },
    reason: string,
  ): Promise<boolean> {
    const revoked = await this.db.transaction(async (tx) => {
      const [grant] = await tx
        .update(oauthGrants)
        .set({ revokedAt: new Date() })
        .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)))
        .returning({
          workspaceId: oauthGrants.workspaceId,
          userId: oauthGrants.userId,
          clientId: oauthGrants.clientId,
          clientName: oauthGrants.clientName,
        });
      if (!grant) return null;
      await this.audit.record(
        {
          workspaceId: grant.workspaceId,
          ...actor,
          action: "agent.token_revoke",
          target: grantId,
          meta: { kind: "oauth", clientId: grant.clientId, name: grant.clientName, reason },
        },
        tx,
      );
      return { userId: grant.userId, workspaceId: grant.workspaceId };
    });
    if (revoked) await this.access.changed(revoked);
    return revoked !== null;
  }

  private redirectWith(redirectUri: string, params: Record<string, string>): string {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    // RFC 9207: the client checks which server answered (mix-up protection).
    url.searchParams.set("iss", this.issuer);
    return url.toString();
  }
}
