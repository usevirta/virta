import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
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

/**
 * Response headers of an asset, except `cache-control`. Content is addressed by sha256, so it never
 * changes, but the signature is what grants access: `cache-control` keeps the response fresh (and
 * immutable) only for the signature's remaining lifetime, computed when the response is written
 * (lookup and storage reads take time), so no cache serves it after `exp`. Anything that is not
 * an inert raster image gets a sandboxing CSP so direct navigation to the render origin never runs
 * active content, and document-like types are served as attachments (subresource loads ignore
 * both headers).
 */
export function assetHeaders(asset: AssetRecord): OutgoingHttpHeaders {
  const mime = MIME_PATTERN.test(asset.mime)
    ? asset.mime.toLowerCase()
    : "application/octet-stream";
  const headers: OutgoingHttpHeaders = {
    ...BASE_HEADERS,
    "content-type": mime,
    etag: `"${asset.sha256}"`,
    "accept-ranges": "none",
  };
  if (!INERT_TYPES.has(mime)) headers["content-security-policy"] = "default-src 'none'; sandbox";
  if (DOCUMENT_TYPES.has(mime)) headers["content-disposition"] = "attachment";
  return headers;
}

function matchesEtag(req: IncomingMessage, sha256: string): boolean {
  const header = req.headers["if-none-match"];
  if (!header) return false;
  return header
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === "*" || tag === `"${sha256}"`);
}

/**
 * `GET|HEAD /a/<assetId>?ws&exp&kid&sig`. Order of checks: signature and expiry (403), asset
 * exists (404), asset belongs to the signed workspace (403), asset is servable (409 while an SVG
 * awaits sanitization, 404 once rejected), then cache or storage.
 */
export async function handleAsset(
  req: IncomingMessage,
  res: ServerResponse,
  rawAssetId: string,
  query: URLSearchParams,
  deps: AssetRouteDeps,
): Promise<void> {
  const verified = deps.verify(rawAssetId, query);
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
  const assetOnly = assetHeaders(asset);
  /** Headers at the moment they are written. */
  const headersNow = (): OutgoingHttpHeaders => ({
    ...assetOnly,
    "cache-control": signedCacheControl(verified.expiresAt, now()),
  });
  if (matchesEtag(req, asset.sha256)) {
    res.writeHead(304, headersNow()).end();
    return;
  }
  const cacheKey = rawAssetId;
  const cached = deps.cache.get(cacheKey);
  if (cached) {
    res.writeHead(200, { ...headersNow(), "content-length": cached.body.length });
    res.end(req.method === "HEAD" ? undefined : cached.body);
    return;
  }
  if (req.method === "HEAD") {
    res.writeHead(200, { ...headersNow(), "content-length": asset.size }).end();
    return;
  }

  const object = await deps.store.get(asset.storageKey);
  deps.onStoreFetch?.();
  if (!object) {
    writeLog({ level: "error", message: "Asset object missing from storage", assetId: rawAssetId });
    sendError(res, 404, "not_found", "Asset not found");
    return;
  }
  const length = object.contentLength ?? asset.size;
  const cacheable = deps.cache.accepts(length);
  const chunks: Buffer[] = [];
  const tap = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (cacheable) chunks.push(chunk);
      callback(null, chunk);
    },
  });
  res.writeHead(200, { ...headersNow(), "content-length": length });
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
    if (body.length === length) deps.cache.set(cacheKey, { body });
  }
}
