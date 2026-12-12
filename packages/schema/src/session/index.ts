import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

/**
 * Server-side sessions shared by every service that authenticates browser users (API, collab).
 * The client only holds an opaque random id in a cookie; Redis stores a record under the id's
 * hash. Lifetime is sliding: each successful lookup extends it by `ttlSeconds`, but a session
 * never outlives `absoluteTtlSeconds` from its creation.
 */

/** Number of random bytes behind session ids and other bearer secrets (256 bits). */
export const TOKEN_BYTES = 32;

/** Default sliding session lifetime: 30 days. */
export const DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Default hard maximum session age: 90 days. */
export const DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS = 90 * 24 * 60 * 60;

/** An unguessable, URL-safe secret. */
export function generateToken(): string {
  return randomBytes(TOKEN_BYTES).toString("base64url");
}

/**
 * One-way digest used as the storage key for a secret, so a leaked Redis dump yields no usable
 * links or sessions. Lookups are by exact key, so no secret is ever compared in application code.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** `__Host-` binds the cookie to the API host over HTTPS; plain-http development uses a bare name. */
export function sessionCookieName(secure: boolean): string {
  return secure ? "__Host-virta_session" : "virta_session";
}

/** Reads one cookie from a raw Cookie header; returns undefined when absent or malformed. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value) || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The subset of a Redis client the session store needs (satisfied by ioredis). */
export interface SessionRedis {
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  getex(key: string, mode: "EX", seconds: number): Promise<string | null>;
  del(key: string): Promise<number>;
}

export type SessionLifetime = {
  /** Sliding lifetime: every successful lookup extends the session by this amount. */
  ttlSeconds: number;
  /** Hard maximum age, regardless of activity. */
  absoluteTtlSeconds: number;
};

const SessionRecord = z.object({ userId: z.uuid(), createdAt: z.string() });

export const sessionKey = (sessionId: string) => `session:${hashToken(sessionId)}`;

/** Stores a new session for `userId` and returns its opaque id (the cookie value). */
export async function createSession(
  redis: SessionRedis,
  userId: string,
  lifetime: SessionLifetime,
): Promise<string> {
  const sessionId = generateToken();
  const record = { userId, createdAt: new Date().toISOString() };
  await redis.set(sessionKey(sessionId), JSON.stringify(record), "EX", lifetime.ttlSeconds);
  return sessionId;
}

type SessionRecord = z.infer<typeof SessionRecord>;

function parseRecord(raw: string | null): SessionRecord | null {
  if (raw === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = SessionRecord.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function withinAbsoluteLifetime(record: SessionRecord, absoluteTtlSeconds: number): boolean {
  const ageMs = Date.now() - Date.parse(record.createdAt);
  return ageMs < absoluteTtlSeconds * 1000;
}

/** Returns the session's user id and extends its lifetime, or null for an unknown session. */
export async function resolveSession(
  redis: SessionRedis,
  sessionId: string,
  lifetime: SessionLifetime,
): Promise<string | null> {
  const record = parseRecord(await redis.getex(sessionKey(sessionId), "EX", lifetime.ttlSeconds));
  if (record === null) return null;
  if (!withinAbsoluteLifetime(record, lifetime.absoluteTtlSeconds)) {
    await destroySession(redis, sessionId);
    return null;
  }
  return record.userId;
}

/** The subset of a Redis client `peekSession` needs (satisfied by ioredis). */
export interface SessionReader {
  get(key: string): Promise<string | null>;
}

/**
 * Returns the session's user id without extending its lifetime, or null for an unknown or
 * expired session. For background re-validation of long-lived connections: only user activity
 * may keep a session alive, so an idle connection never renews the sliding lifetime.
 */
export async function peekSession(
  redis: SessionReader,
  sessionId: string,
  lifetime: Pick<SessionLifetime, "absoluteTtlSeconds">,
): Promise<string | null> {
  const record = parseRecord(await redis.get(sessionKey(sessionId)));
  if (record === null || !withinAbsoluteLifetime(record, lifetime.absoluteTtlSeconds)) {
    return null;
  }
  return record.userId;
}

export async function destroySession(redis: SessionRedis, sessionId: string): Promise<void> {
  await redis.del(sessionKey(sessionId));
}

/** The subset of a Redis client `revokeSession` needs (satisfied by ioredis). */
export interface SessionRevokeRedis {
  getdel(key: string): Promise<string | null>;
}

/**
 * Destroys a session atomically and returns the user it belonged to (null when it did not exist
 * or was unreadable), so the caller can tell live connections of that user to re-authorize.
 */
export async function revokeSession(
  redis: SessionRevokeRedis,
  sessionId: string,
): Promise<string | null> {
  return parseRecord(await redis.getdel(sessionKey(sessionId)))?.userId ?? null;
}
