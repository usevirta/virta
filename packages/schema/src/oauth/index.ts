import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import { API_TOKEN_PREFIX, findApiToken } from "../api-tokens";
import { oauthGrants, oauthTokens, workspaceMembers, type Db } from "../db";
import { effectiveScopes, type McpScope } from "../mcp-scopes";
import type { WorkspaceRole } from "../permissions";

/**
 * OAuth 2.1 for MCP clients (12 · MCP server). Tokens are opaque: a prefix and 32 random bytes in
 * base64url, stored as SHA-256 only, so revocation takes effect on the next request. Access tokens
 * are short lived; refresh tokens rotate on every use.
 */
export const OAUTH_ACCESS_TOKEN_PREFIX = "vat_";
export const OAUTH_REFRESH_TOKEN_PREFIX = "vrf_";
export const OAUTH_ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const OAUTH_REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Authorization codes are single use and live in Redis this long. */
export const OAUTH_CODE_TTL_SECONDS = 60;
/** A pending authorization request waits this long for the user's consent. */
export const OAUTH_REQUEST_TTL_SECONDS = 10 * 60;
/** `last_used_at` of a grant is written at most this often. */
export const OAUTH_LAST_USED_RESOLUTION_MS = 60_000;

const SECRET_BYTES = 32;
const ACCESS_TOKEN_PATTERN = /^vat_[A-Za-z0-9_-]{43}$/;
/** RFC 7636: 43 to 128 unreserved characters. */
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9\-._~]{43,128}$/;
/** An S256 challenge is the base64url SHA-256 of the verifier: always 43 characters. */
export const PKCE_S256_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type OAuthTokenKind = "access" | "refresh";

export function hashOAuthSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function generateOAuthSecret(kind: OAuthTokenKind): { secret: string; hash: string } {
  const prefix = kind === "access" ? OAUTH_ACCESS_TOKEN_PREFIX : OAUTH_REFRESH_TOKEN_PREFIX;
  const secret = `${prefix}${randomBytes(SECRET_BYTES).toString("base64url")}`;
  return { secret, hash: hashOAuthSecret(secret) };
}

/** A random opaque value for codes and pending requests (never stored in clear). */
export function randomOAuthHandle(): string {
  return randomBytes(SECRET_BYTES).toString("base64url");
}

/** Whether `verifier` hashes (S256) to `challenge`; compared in constant time. */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!PKCE_VERIFIER_PATTERN.test(verifier) || !PKCE_S256_CHALLENGE_PATTERN.test(challenge)) {
    return false;
  }
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

/**
 * The canonical form of a resource indicator (RFC 8707, MCP canonical server URI): http(s), no
 * query or fragment, lowercase scheme and host, no trailing slash. Null when not acceptable.
 */
export function canonicalResourceUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.search !== "" || url.hash !== "" || value.includes("#")) return null;
  if (url.username !== "" || url.password !== "") return null;
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${path}`;
}

/** The canonical resource of the MCP endpoint served under `mcpBaseUrl` (MCP_URL). */
export function mcpResourceUrl(mcpBaseUrl: string): string {
  const resource = canonicalResourceUrl(`${mcpBaseUrl.replace(/\/+$/, "")}/mcp`);
  if (resource === null) throw new Error(`Invalid MCP URL: ${mcpBaseUrl}`);
  return resource;
}

export type VerifiedOAuthToken = {
  grantId: string;
  /** The access token's own row: agent sessions are bound to it (its scopes, its expiry). */
  tokenRowId: string;
  userId: string;
  workspaceId: string;
  clientName: string;
  role: WorkspaceRole;
  scopes: McpScope[];
};

/**
 * Resolves an OAuth access token issued for `resource`, or null when it is malformed, unknown,
 * expired, issued for another resource, its grant is revoked, or its user left the workspace.
 */
export async function findOAuthAccessToken(
  db: Db,
  secret: string,
  resource: string,
  now: Date = new Date(),
): Promise<VerifiedOAuthToken | null> {
  if (!ACCESS_TOKEN_PATTERN.test(secret)) return null;
  const [match] = await db
    .select({
      grantId: oauthGrants.id,
      tokenRowId: oauthTokens.id,
      userId: oauthGrants.userId,
      workspaceId: oauthGrants.workspaceId,
      clientName: oauthGrants.clientName,
      grantScopes: oauthGrants.scopes,
      tokenScopes: oauthTokens.scopes,
      resource: oauthGrants.resource,
      role: workspaceMembers.role,
    })
    .from(oauthTokens)
    .innerJoin(oauthGrants, eq(oauthGrants.id, oauthTokens.grantId))
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, oauthGrants.workspaceId),
        eq(workspaceMembers.userId, oauthGrants.userId),
      ),
    )
    .where(
      and(
        eq(oauthTokens.hash, hashOAuthSecret(secret)),
        eq(oauthTokens.kind, "access"),
        gt(oauthTokens.expiresAt, now),
        isNull(oauthGrants.revokedAt),
      ),
    );
  // Audience binding: a token issued for another resource is never accepted here.
  if (!match || match.resource !== resource) return null;
  await db
    .update(oauthGrants)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(oauthGrants.id, match.grantId),
        isNull(oauthGrants.revokedAt),
        or(
          isNull(oauthGrants.lastUsedAt),
          lt(oauthGrants.lastUsedAt, new Date(now.getTime() - OAUTH_LAST_USED_RESOLUTION_MS)),
        ),
      ),
    );
  return {
    grantId: match.grantId,
    tokenRowId: match.tokenRowId,
    userId: match.userId,
    workspaceId: match.workspaceId,
    clientName: match.clientName,
    role: match.role,
    // The token's own scopes, within the grant, within what the role allows now.
    scopes: effectiveScopes(
      match.tokenScopes.filter((scope) => match.grantScopes.includes(scope)),
      match.role,
    ),
  };
}

/** Who an MCP request acts for, whichever kind of bearer token it carries. */
export type McpCredential = {
  kind: "api_token" | "oauth";
  /** The API token id or the OAuth grant id. */
  credentialId: string;
  userId: string;
  workspaceId: string;
  role: WorkspaceRole;
  scopes: McpScope[];
  /** The authorized client's name (OAuth) or the API token's name. */
  clientName: string;
  /** OAuth: the row of the access token presented, whose scopes and expiry bind sessions. */
  tokenRowId?: string;
};

/** Resolves a bearer token presented to the MCP server at `resource`: API token or OAuth. */
export async function findMcpCredential(
  db: Db,
  secret: string,
  resource: string,
  now: Date = new Date(),
): Promise<McpCredential | null> {
  if (secret.startsWith(API_TOKEN_PREFIX)) {
    const token = await findApiToken(db, secret, now);
    if (!token) return null;
    const { tokenId, name, userId, workspaceId, role, scopes } = token;
    return {
      kind: "api_token",
      credentialId: tokenId,
      userId,
      workspaceId,
      role,
      scopes,
      clientName: name,
    };
  }
  const token = await findOAuthAccessToken(db, secret, resource, now);
  if (!token) return null;
  const { grantId, tokenRowId, userId, workspaceId, role, scopes, clientName } = token;
  return {
    kind: "oauth",
    credentialId: grantId,
    tokenRowId,
    userId,
    workspaceId,
    role,
    scopes,
    clientName,
  };
}
