import { createHash, randomBytes } from "node:crypto";

/** Number of random bytes behind magic link tokens and session ids (256 bits). */
export const TOKEN_BYTES = 32;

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
