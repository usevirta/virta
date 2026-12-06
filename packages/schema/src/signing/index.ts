import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed asset URLs for the render origin (09 · Storage). The API signs, the render origin
 * verifies; both share the secret. The signature is an HMAC-SHA256 over a canonical string that
 * binds the asset, the workspace that may read it, the expiry and the key id, so a URL can be
 * neither retargeted to another asset or workspace nor extended.
 */

/** Default lifetime of a signed asset URL: 24 hours. */
export const DEFAULT_ASSET_URL_TTL_SECONDS = 24 * 60 * 60;

/** Signatures expiring further in the future than this are rejected: 7 days. */
export const DEFAULT_MAX_ASSET_URL_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Minimum secret length accepted for signing keys. */
export const MIN_SIGNING_SECRET_LENGTH = 32;

/**
 * Secrets that were published with the repository (development defaults). Anyone can sign URLs
 * with them, so production refuses to start with one of them.
 */
export const PUBLISHED_SIGNING_SECRETS: readonly string[] = [
  "ebefb08656bcd519f43344351aea0c19e4e715e17de5e8d4d29cb6c4f9816956",
];

/** Key ids are short opaque labels that select the secret during rotation. */
export const SIGNING_KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

/** Base64url HMAC-SHA256 digest (32 bytes, unpadded). */
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type SigningKey = { kid: string; secret: string };

/**
 * Keys a verifier accepts: the current one (also used to sign) and, during a rotation, earlier
 * ones that may still appear in URLs that have not expired yet.
 */
export type SigningKeyring = { current: SigningKey; previous?: SigningKey[] };

export type AssetSignatureParams = {
  assetId: string;
  workspaceId: string;
  /** Expiry as Unix time in seconds. */
  exp: number;
};

export type SignedAssetQuery = { ws: string; exp: string; kid: string; sig: string };

export type VerifyFailure = "malformed" | "unknown_key" | "bad_signature" | "expired" | "too_far";

export type VerifyResult = { ok: true } | { ok: false; reason: VerifyFailure };

function assertKey(key: SigningKey): void {
  if (!SIGNING_KEY_ID_PATTERN.test(key.kid)) throw new Error("Invalid signing key id");
  if (key.secret.length < MIN_SIGNING_SECRET_LENGTH) {
    throw new Error(`Signing secret must be at least ${MIN_SIGNING_SECRET_LENGTH} characters`);
  }
}

/** Canonical string covered by the signature; versioned so the format can change later. */
export function canonicalAssetString(params: AssetSignatureParams, kid: string): string {
  return ["virta-asset-v1", kid, params.assetId, params.workspaceId, String(params.exp)].join("|");
}

function digest(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

/** Signs one asset read for a workspace. Returns the query parameters to append to `/a/<assetId>`. */
export function signAsset(params: AssetSignatureParams, key: SigningKey): SignedAssetQuery {
  assertKey(key);
  if (!Number.isSafeInteger(params.exp) || params.exp <= 0) throw new Error("Invalid expiry");
  const sig = digest(key.secret, canonicalAssetString(params, key.kid)).toString("base64url");
  return { ws: params.workspaceId, exp: String(params.exp), kid: key.kid, sig };
}

export type SignAssetUrlOptions = {
  /** Public base URL of the render origin, e.g. `https://render.example.com`. */
  baseUrl: string;
  assetId: string;
  workspaceId: string;
  key: SigningKey;
  ttlSeconds?: number;
  /** Current time in milliseconds; injectable for tests. */
  now?: number;
};

/** Full signed URL of an asset on the render origin. */
export function signAssetUrl(options: SignAssetUrlOptions): string {
  const now = options.now ?? Date.now();
  const ttl = options.ttlSeconds ?? DEFAULT_ASSET_URL_TTL_SECONDS;
  const exp = Math.floor(now / 1000) + ttl;
  const query = signAsset(
    { assetId: options.assetId, workspaceId: options.workspaceId, exp },
    options.key,
  );
  const url = new URL(
    `a/${encodeURIComponent(options.assetId)}`,
    withTrailingSlash(options.baseUrl),
  );
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  return url.toString();
}

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

export type VerifyAssetOptions = {
  keyring: SigningKeyring;
  /** Current time in milliseconds; injectable for tests. */
  now?: number;
  maxTtlSeconds?: number;
};

/**
 * Verifies a signed asset request. The signature is checked before the expiry so an attacker
 * learns nothing about time windows from unsigned input; the comparison is constant-time.
 */
export function verifyAsset(
  assetId: string,
  query: SignedAssetQuery,
  options: VerifyAssetOptions,
): VerifyResult {
  if (!/^[1-9][0-9]{0,15}$/.test(query.exp) || !SIGNATURE_PATTERN.test(query.sig)) {
    return { ok: false, reason: "malformed" };
  }
  const keys = [options.keyring.current, ...(options.keyring.previous ?? [])];
  const key = keys.find((candidate) => candidate.kid === query.kid);
  if (!key) return { ok: false, reason: "unknown_key" };

  const exp = Number(query.exp);
  const expected = digest(
    key.secret,
    canonicalAssetString({ assetId, workspaceId: query.ws, exp }, key.kid),
  );
  const given = Buffer.from(query.sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: "bad_signature" };
  }

  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
  if (exp <= nowSeconds) return { ok: false, reason: "expired" };
  const maxTtl = options.maxTtlSeconds ?? DEFAULT_MAX_ASSET_URL_TTL_SECONDS;
  if (exp > nowSeconds + maxTtl) return { ok: false, reason: "too_far" };
  return { ok: true };
}
