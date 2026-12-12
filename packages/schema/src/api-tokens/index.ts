import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { apiTokens, workspaceMembers, type Db } from "../db";
import { RateLimitedError } from "../errors";
import { effectiveScopes, type McpScope } from "../mcp-scopes";
import type { WorkspaceRole } from "../permissions";

/**
 * Personal API tokens (12 · MCP server): `vrt_` followed by 32 random bytes in base64url. The
 * server keeps the SHA-256 of the token and its first characters; the token itself is shown once.
 * Verification selects rows by prefix and compares digests in constant time, so no secret
 * comparison depends on how many characters match.
 */
export const API_TOKEN_PREFIX = "vrt_";
const SECRET_BYTES = 32;
const LOOKUP_CHARS = 8;
const TOKEN_PATTERN = /^vrt_[A-Za-z0-9_-]{43}$/;

/** Length of the stored prefix: `vrt_` plus the first characters of the random part. */
export const API_TOKEN_PREFIX_LENGTH = API_TOKEN_PREFIX.length + LOOKUP_CHARS;

/** Lifetimes offered at creation, in days; `null` (never) is also allowed. */
export const API_TOKEN_EXPIRY_DAYS = [7, 30, 90, 365] as const;
export type ApiTokenExpiryDays = (typeof API_TOKEN_EXPIRY_DAYS)[number];

/** `last_used_at` is written at most this often per token, to keep verification read-mostly. */
export const API_TOKEN_LAST_USED_RESOLUTION_MS = 60_000;

export type NewApiToken = { secret: string; prefix: string; hash: string };

export function hashApiToken(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/** The stored prefix of a well-formed token; null for anything that is not one. */
export function apiTokenPrefix(secret: string): string | null {
  return TOKEN_PATTERN.test(secret) ? secret.slice(0, API_TOKEN_PREFIX_LENGTH) : null;
}

export function generateApiToken(): NewApiToken {
  const secret = `${API_TOKEN_PREFIX}${randomBytes(SECRET_BYTES).toString("base64url")}`;
  return { secret, prefix: secret.slice(0, API_TOKEN_PREFIX_LENGTH), hash: hashApiToken(secret) };
}

export type VerifiedApiToken = {
  tokenId: string;
  /** Name the owner gave the token; agents acting with it show it as their client name. */
  name: string;
  userId: string;
  workspaceId: string;
  /** The owner's current role in the workspace: tokens never outlive the membership. */
  role: WorkspaceRole;
  /** Granted scopes the current role still allows (see `effectiveScopes`). */
  scopes: McpScope[];
};

function sameDigest(storedHex: string, digest: Buffer): boolean {
  const stored = Buffer.from(storedHex, "hex");
  return stored.length === digest.length && timingSafeEqual(stored, digest);
}

/**
 * Resolves a presented token to its owner, or null when it is malformed, unknown, revoked,
 * expired, from before prefixes existed, or its owner is no longer a member of the workspace.
 * Records last use.
 */
export async function findApiToken(
  db: Db,
  secret: string,
  now: Date = new Date(),
): Promise<VerifiedApiToken | null> {
  const prefix = apiTokenPrefix(secret);
  if (prefix === null) return null;
  const rows = await db
    .select({
      id: apiTokens.id,
      name: apiTokens.name,
      userId: apiTokens.userId,
      workspaceId: apiTokens.workspaceId,
      scopes: apiTokens.scopes,
      hash: apiTokens.hash,
      expiresAt: apiTokens.expiresAt,
      role: workspaceMembers.role,
    })
    .from(apiTokens)
    .innerJoin(
      workspaceMembers,
      and(
        eq(workspaceMembers.workspaceId, apiTokens.workspaceId),
        eq(workspaceMembers.userId, apiTokens.userId),
      ),
    )
    .where(and(eq(apiTokens.prefix, prefix), isNull(apiTokens.revokedAt)));
  const digest = Buffer.from(hashApiToken(secret), "hex");
  const match = rows.find((row) => sameDigest(row.hash, digest));
  if (!match || (match.expiresAt !== null && match.expiresAt <= now)) return null;
  // The predicate is rechecked under the row lock: concurrent uses write at most once per
  // resolution window, never move the timestamp backwards, and never touch a token revoked
  // since the lookup.
  await db
    .update(apiTokens)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(apiTokens.id, match.id),
        isNull(apiTokens.revokedAt),
        or(
          isNull(apiTokens.lastUsedAt),
          lt(apiTokens.lastUsedAt, new Date(now.getTime() - API_TOKEN_LAST_USED_RESOLUTION_MS)),
        ),
      ),
    );
  return {
    tokenId: match.id,
    name: match.name,
    userId: match.userId,
    workspaceId: match.workspaceId,
    role: match.role,
    scopes: effectiveScopes(match.scopes, match.role),
  };
}

/** The subset of a Redis client the failure counter needs (satisfied by ioredis). */
export interface ApiTokenFailureStore {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export type CredentialVerifierOptions<T> = {
  db: Db;
  redis: ApiTokenFailureStore;
  /** Failed attempts allowed per client within the window. */
  maxFailures?: number;
  windowSeconds?: number;
  /** The database lookup of a presented secret. */
  lookup: (db: Db, secret: string, now: Date) => Promise<T | null>;
};

export type ApiTokenVerifierOptions = Omit<
  CredentialVerifierOptions<VerifiedApiToken>,
  "lookup"
> & {
  /** The database lookup; replaceable in tests to simulate slow or failing queries. */
  lookup?: CredentialVerifierOptions<VerifiedApiToken>["lookup"];
};

export const API_TOKEN_MAX_FAILURES = 10;
export const API_TOKEN_FAILURE_WINDOW_SECONDS = 300;

// Reserves one attempt atomically. A window is a hash { count, id } that expires with the
// window; its id tells windows apart, so a release never reaches a later window that reuses the
// key. Refuses once the budget is spent, otherwise counts the attempt.
// Returns { admitted, remaining ttl in ms, window id }.
const RESERVE_SCRIPT = `
local count = tonumber(redis.call('HGET', KEYS[1], 'count') or '0')
if count >= tonumber(ARGV[1]) then return { 0, redis.call('PTTL', KEYS[1]), '' } end
if redis.call('EXISTS', KEYS[1]) == 0 then
  local now = redis.call('TIME')
  redis.call('HSET', KEYS[1], 'id', now[1] .. '.' .. now[2], 'count', 0)
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
redis.call('HINCRBY', KEYS[1], 'count', 1)
return { 1, redis.call('PTTL', KEYS[1]), redis.call('HGET', KEYS[1], 'id') }
`;
// Gives a reservation back (a success, or a lookup that failed for reasons of its own), only
// to the window that granted it.
const RELEASE_SCRIPT = `
if redis.call('HGET', KEYS[1], 'id') == ARGV[1] and tonumber(redis.call('HGET', KEYS[1], 'count')) > 0 then
  redis.call('HINCRBY', KEYS[1], 'count', -1)
end
return 0
`;

export type CredentialVerifier<T> = {
  /**
   * Verifies a presented token for a client (its IP address, say). Throws `rate_limited` while
   * the client has no attempt left in its failure budget, before looking at the token, so
   * guessing is capped even under concurrency.
   */
  verify(secret: string, clientKey: string, now?: Date): Promise<T | null>;
};

export type ApiTokenVerifier = CredentialVerifier<VerifiedApiToken>;

/** Token verification shared by the API and the MCP server, with failures rate limited. */
export function createApiTokenVerifier(options: ApiTokenVerifierOptions): ApiTokenVerifier {
  return createCredentialVerifier({ ...options, lookup: options.lookup ?? findApiToken });
}

/**
 * Any bearer secret verification (API tokens, OAuth access tokens) behind one failure budget per
 * client: a guesser cannot spread attempts over credential kinds.
 */
export function createCredentialVerifier<T>(
  options: CredentialVerifierOptions<T>,
): CredentialVerifier<T> {
  const maxFailures = options.maxFailures ?? API_TOKEN_MAX_FAILURES;
  const windowMs = (options.windowSeconds ?? API_TOKEN_FAILURE_WINDOW_SECONDS) * 1000;
  const lookup = options.lookup;
  return {
    async verify(secret, clientKey, now = new Date()) {
      const key = `ratelimit:api-token-attempts:${clientKey}`;
      // Every attempt takes a slot before the lookup, so a burst cannot outrun the budget;
      // a success gives its slot back and only failures stay counted.
      const [admitted, ttlMs, windowId] = (await options.redis.eval(
        RESERVE_SCRIPT,
        1,
        key,
        maxFailures,
        windowMs,
      )) as [number, number, string];
      if (admitted !== 1) {
        throw new RateLimitedError(Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : 0) / 1000)));
      }
      const release = () => options.redis.eval(RELEASE_SCRIPT, 1, key, windowId);
      let token: T | null;
      try {
        token = await lookup(options.db, secret, now);
      } catch (error) {
        // An outage is not a failed guess: it must not spend the client's budget.
        await release().catch(() => undefined);
        throw error;
      }
      if (token) await release();
      return token;
    },
  };
}
