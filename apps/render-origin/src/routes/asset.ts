import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ASSET_VARIANTS, assetVariantKey, type AssetVariant } from "@virta/schema/storage/keys";
import { z } from "zod";
import { BASE_HEADERS, sendError, signedCacheControl, writeLog } from "../http";
import type { AssetCache } from "../cache";
import type { AssetVerifier } from "../signing";
import type { AssetLookup, AssetRecord, ObjectStore } from "../storage";
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";

export type AssetRouteDeps = {
  verify: AssetVerifier;
  lookup: AssetLookup;
  store: ObjectStore;
  cache: AssetCache;
  /** Called once per object read from storage; exposed as a metric. */
  onStoreFetch?: () => void;
  /** Current time in milliseconds; injectable for tests. */
  now?: () => number;
};

const AssetId = z.uuid();

const MIME_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

/** Raster images cannot carry active content, even when opened as a top-level document. */
const INERT_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);

/** Types a browser would render as a document with scripts if navigated to directly. */
const DOCUMENT_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "application/xml",
  "text/xml",
]);

/** What one response serves: the original or a rendition of it. */
type Served = { mime: string; etag: string; storageKey: string; cacheKey: string; size?: number };

/**
 * Response headers of an asset, except `cache-control`. Content is addressed by sha256, so it never
 * changes, but the signature is what grants access: `cache-control` keeps the response fresh (and
 * immutable) only for the signature's remaining lifetime, computed when the response is written
 * (lookup and storage reads take time), so no cache serves it after `exp`. Anything that is not
 * an inert raster image gets a sandboxing CSP so direct navigation to the render origin never runs
 * active content, and document-like types are served as attachments (subresource loads ignore
 * both headers).
 */
export function assetHeaders(served: Pick<Served, "mime" | "etag">): OutgoingHttpHeaders {
  const mime = MIME_PATTERN.test(served.mime)
    ? served.mime.toLowerCase()
    : "application/octet-stream";
  const headers: OutgoingHttpHeaders = {
    ...BASE_HEADERS,
    "content-type": mime,
    etag: `"${served.etag}"`,
    "accept-ranges": "none",
  };
  if (!INERT_TYPES.has(mime)) headers["content-security-policy"] = "default-src 'none'; sandbox";
  if (DOCUMENT_TYPES.has(mime)) headers["content-disposition"] = "attachment";
  return headers;
}

function matchesEtag(req: IncomingMessage, etag: string): boolean {
  const header = req.headers["if-none-match"];
  if (!header) return false;
  return header
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === "*" || tag === `"${etag}"`);
}

function original(assetId: string, asset: AssetRecord): Served {
  return {
    mime: asset.mime,
    etag: asset.sha256,
    storageKey: asset.storageKey,
    cacheKey: assetId,
    size: asset.size,
  };
}

/** Renditions exist for raster images only (the worker skips everything else). */
function rendition(assetId: string, asset: AssetRecord, variant: AssetVariant): Served {
  return {
    mime: variant === "webp" ? "image/webp" : asset.mime,
    etag: `${asset.sha256}-${variant}`,
    storageKey: assetVariantKey(asset.workspaceId, asset.sha256, variant),
    cacheKey: `${assetId}/${variant}`,
  };
}

/**
 * Until the worker has rendered a variant, its URL serves the original, cacheable briefly and
 * never past the signature's expiry.
 */
const FALLBACK_MAX_AGE_SECONDS = 60;

export function fallbackCacheControl(expiresAt: number, nowMs: number): string {
  const remaining = Math.max(0, expiresAt - Math.ceil(nowMs / 1000));
  return `public, max-age=${Math.min(FALLBACK_MAX_AGE_SECONDS, remaining)}`;
}

/**
 * `GET|HEAD /a/<assetId>[/<variant>]?ws&exp&kid&sig`. Order of checks: variant name (404),
 * signature and expiry for that asset and variant (403), asset exists (404), asset belongs to the
 * signed workspace (403), asset is servable (409 while an SVG awaits sanitization, 404 once
 * rejected), then cache or storage. A variant of a non-raster asset, or one the worker has not
 * rendered yet, serves the original.
 */
export async function handleAsset(
  req: IncomingMessage,
  res: ServerResponse,
  rawAssetId: string,
  query: URLSearchParams,
  deps: AssetRouteDeps,
  rawVariant?: string,
): Promise<void> {
  const variant = ASSET_VARIANTS.find((name) => name === rawVariant);
  if (rawVariant !== undefined && variant === undefined) {
    sendError(res, 404, "not_found", "Unknown variant");
    return;
  }
  const verified = deps.verify(rawAssetId, query, variant);
  if (!verified) {
    sendError(res, 403, "forbidden", "Invalid or expired signature");
    return;
  }
  const assetId = AssetId.safeParse(rawAssetId);
  const asset = assetId.success ? await deps.lookup(assetId.data) : undefined;
  if (!asset) {
    sendError(res, 404, "not_found", "Asset not found");
    return;
  }
  if (asset.workspaceId !== verified.workspaceId) {
    sendError(res, 403, "forbidden", "Asset not available for this workspace");
    return;
  }
  if (asset.status === "pending") {
    // Retryable: the worker is sanitizing it. Never cached, the status will change.
    sendError(res, 409, "conflict", "Asset is being processed", { "retry-after": "2" });
    return;
  }
  if (asset.status !== "ready") {
    sendError(res, 404, "not_found", "Asset not found");
    return;
  }

  const now = deps.now ?? Date.now;
  const fallback = original(rawAssetId, asset);
  let served =
    variant && INERT_TYPES.has(asset.mime.toLowerCase())
      ? rendition(rawAssetId, asset, variant)
      : fallback;
  let cacheControl = () => signedCacheControl(verified.expiresAt, now());

  if (matchesEtag(req, served.etag)) {
    res.writeHead(304, { ...assetHeaders(served), "cache-control": cacheControl() }).end();
    return;
  }
  const cached = deps.cache.get(served.cacheKey);
  if (cached) {
    res.writeHead(200, {
      ...assetHeaders(served),
      "cache-control": cacheControl(),
      "content-length": cached.body.length,
    });
    res.end(req.method === "HEAD" ? undefined : cached.body);
    return;
  }
  if (req.method === "HEAD" && served.size !== undefined) {
    res
      .writeHead(200, {
        ...assetHeaders(served),
        "cache-control": cacheControl(),
        "content-length": served.size,
      })
      .end();
    return;
  }

  let object = await deps.store.get(served.storageKey);
  deps.onStoreFetch?.();
  if (!object && served !== fallback) {
    served = fallback;
    cacheControl = () => fallbackCacheControl(verified.expiresAt, now());
    const cachedOriginal = deps.cache.get(served.cacheKey);
    if (cachedOriginal) {
      res.writeHead(200, {
        ...assetHeaders(served),
        "cache-control": cacheControl(),
        "content-length": cachedOriginal.body.length,
      });
      res.end(req.method === "HEAD" ? undefined : cachedOriginal.body);
      return;
    }
    object = await deps.store.get(served.storageKey);
    deps.onStoreFetch?.();
  }
  if (!object) {
    writeLog({ level: "error", message: "Asset object missing from storage", assetId: rawAssetId });
    sendError(res, 404, "not_found", "Asset not found");
    return;
  }
  const length = object.contentLength ?? served.size;
  const headers = {
    ...assetHeaders(served),
    "cache-control": cacheControl(),
    ...(length === undefined ? {} : { "content-length": length }),
  };
  if (req.method === "HEAD") {
    object.body.destroy();
    res.writeHead(200, headers).end();
    return;
  }
  const cacheable = length !== undefined && deps.cache.accepts(length);
  const chunks: Buffer[] = [];
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (cacheable) chunks.push(chunk);
      callback(null, chunk);
    },
  });
  res.writeHead(200, headers);
  try {
    await pipeline(object.body, tap, res);
  } catch (error) {
    writeLog({
      level: "warn",
      message: "Asset stream interrupted",
      assetId: rawAssetId,
      error: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  if (cacheable) {
    const body = Buffer.concat(chunks);
    if (body.length === length) deps.cache.set(served.cacheKey, { body });
  }
}
