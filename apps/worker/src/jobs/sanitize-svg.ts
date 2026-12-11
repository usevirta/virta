import { createHash } from "node:crypto";
import { assets, type Db } from "@virta/schema/db";
import { assetStorageKey, type ObjectStorage } from "@virta/schema/storage";
import { and, eq } from "drizzle-orm";
import {
  DEFAULT_SVG_LIMITS,
  SvgRejectedError,
  sanitizeSvg,
  type SvgLimits,
} from "../lib/svg-sanitize";
import type { Readable } from "node:stream";

export const SVG_MIME = "image/svg+xml";

export type SanitizeSvgDeps = {
  db: Db;
  storage: Pick<ObjectStorage, "get" | "put">;
  /** Largest SVG processed; bigger ones are rejected. */
  maxBytes: number;
  limits?: SvgLimits;
};

export type SanitizeSvgResult =
  | { status: "sanitized"; sha256: string; removed: string[]; removedCount: number }
  | { status: "rejected"; reason: string }
  | { status: "skipped"; reason: "asset-missing" | "not-svg" | "not-pending" };

export class TooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Larger than ${maxBytes} bytes`);
    this.name = "TooLargeError";
  }
}

/** The whole stream; stops with `TooLargeError` past `maxBytes`. Stream errors propagate. */
export async function readAll(body: Readable, maxBytes = Infinity): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of body) {
    const buffer = Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > maxBytes) {
      body.destroy();
      throw new TooLargeError(maxBytes);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * Makes a pending SVG asset servable (M4-03): sanitizes the uploaded bytes, stores the result
 * under its own content-addressed key and points the asset at it (`ready`), or marks the asset
 * `rejected` when it cannot be sanitized. Idempotent: only a `pending` asset is processed, and
 * both outcomes are written conditionally on it still being `pending`, so a repeated or
 * concurrent delivery changes nothing.
 */
export async function sanitizeSvgAsset(
  deps: SanitizeSvgDeps,
  assetId: string,
): Promise<SanitizeSvgResult> {
  const [asset] = await deps.db
    .select({
      workspaceId: assets.workspaceId,
      mime: assets.mime,
      status: assets.status,
      storageKey: assets.storageKey,
      size: assets.size,
    })
    .from(assets)
    .where(eq(assets.id, assetId));
  if (!asset) return { status: "skipped", reason: "asset-missing" };
  if (asset.mime !== SVG_MIME) return { status: "skipped", reason: "not-svg" };
  if (asset.status !== "pending") return { status: "skipped", reason: "not-pending" };

  const pending = and(eq(assets.id, assetId), eq(assets.status, "pending"));
  const reject = async (reason: string): Promise<SanitizeSvgResult> => {
    await deps.db.update(assets).set({ status: "rejected" }).where(pending);
    return { status: "rejected", reason };
  };

  if (asset.size > deps.maxBytes) return reject(`larger than ${deps.maxBytes} bytes`);
  const body = await deps.storage.get(asset.storageKey);
  if (!body) return reject("stored object missing");
  // Read errors are transient and propagate, so the job is retried; only content is judged.
  let raw: Buffer;
  try {
    raw = await readAll(body, deps.maxBytes);
  } catch (error) {
    if (error instanceof TooLargeError) return reject(error.message);
    throw error;
  }
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    return reject("not UTF-8");
  }
  let result;
  try {
    result = sanitizeSvg(source, deps.limits ?? DEFAULT_SVG_LIMITS);
  } catch (error) {
    if (error instanceof SvgRejectedError) return reject(error.message);
    throw error;
  }

  const bytes = Buffer.from(result.svg);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const storageKey = assetStorageKey(asset.workspaceId, sha256);
  await deps.storage.put(storageKey, bytes, SVG_MIME);
  await deps.db
    .update(assets)
    .set({ storageKey, sha256, size: bytes.length, status: "ready" })
    .where(pending);
  return {
    status: "sanitized",
    sha256,
    removed: result.removed,
    removedCount: result.removedCount,
  };
}
