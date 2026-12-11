import { assets, type Db } from "@virta/schema/db";
import {
  ASSET_VARIANTS,
  assetVariantKey,
  type AssetVariant,
  type ObjectStorage,
} from "@virta/schema/storage";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import sharp, { type FormatEnum, type Sharp } from "sharp";
import { readAll } from "./sanitize-svg";

/** Raster types the worker renders, with the format sharp must detect in the bytes. */
const RASTER_FORMATS: Record<string, keyof FormatEnum> = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
  "image/avif": "heif",
  "image/gif": "gif",
};

const THUMBNAIL_SIDES: Record<Exclude<AssetVariant, "webp">, number> = { "256": 256, "1024": 1024 };

/** WebP cannot encode a side longer than this. */
const WEBP_MAX_SIDE = 16_383;

export type ImageLimits = {
  /** Pixels of one frame. */
  maxPixels: number;
  maxFrames: number;
  /** Pixels of all frames together (what an animated image decodes to). */
  maxTotalPixels: number;
};

export const DEFAULT_IMAGE_LIMITS: ImageLimits = {
  maxPixels: 50_000_000,
  maxFrames: 300,
  maxTotalPixels: 100_000_000,
};

/** Working set of one job per input pixel: the decoded RGBA source plus one RGBA rendition. */
const BYTES_PER_PIXEL = 8;

/**
 * Limits one job can honour within `memoryBytes`: the pixel caps are lowered to what the budget
 * holds, so a single job never needs more than the whole budget.
 */
export function effectiveImageLimits(memoryBytes: number, limits: ImageLimits): ImageLimits {
  const cap = Math.floor(memoryBytes / BYTES_PER_PIXEL);
  return {
    maxPixels: Math.min(limits.maxPixels, cap),
    maxFrames: limits.maxFrames,
    maxTotalPixels: Math.min(limits.maxTotalPixels, cap),
  };
}

/** Variant jobs that fit in `memoryBytes` together when each may hit `limits.maxTotalPixels`. */
export function imageJobConcurrency(memoryBytes: number, limits: ImageLimits): number {
  return Math.max(1, Math.floor(memoryBytes / (limits.maxTotalPixels * BYTES_PER_PIXEL)));
}

export type ImageVariantsDeps = {
  db: Db;
  storage: Pick<ObjectStorage, "get" | "head" | "put">;
  limits?: ImageLimits;
};

export type VariantSkip = { variant: AssetVariant; reason: "output-too-large" | "render-failed" };

export type ImageVariantsResult =
  | {
      status: "processed";
      width: number;
      height: number;
      written: AssetVariant[];
      skipped: VariantSkip[];
    }
  | { status: "skipped"; reason: "too-large"; detail: string; width: number; height: number }
  | {
      status: "skipped";
      reason: "asset-missing" | "not-raster" | "up-to-date" | "source-missing" | "undecodable";
    };

/**
 * Animated GIF and WebP keep all frames; the others are single images. `limitInputPixels` makes
 * libvips refuse to decode more than the limits allow (the header alone is read without it).
 */
function open(source: Buffer, limitInputPixels: number | false): Sharp {
  return sharp(source, { animated: true, failOn: "error", limitInputPixels });
}

/** One variant in the source's own format (thumbnails) or as WebP, never upscaled. */
async function render(
  source: Buffer,
  limits: ImageLimits,
  variant: AssetVariant,
  format: keyof FormatEnum,
): Promise<Buffer> {
  const image = open(source, limits.maxTotalPixels).autoOrient();
  if (variant === "webp") return image.webp().toBuffer();
  const side = THUMBNAIL_SIDES[variant];
  const resized = image.resize(side, side, { fit: "inside", withoutEnlargement: true });
  return resized.toFormat(format === "heif" ? "avif" : format).toBuffer();
}

/** Why an image is over the limits, if it is. */
function overLimit(
  width: number,
  frameHeight: number,
  frames: number,
  limits: ImageLimits,
): string | undefined {
  if (width * frameHeight > limits.maxPixels) return `frame over ${limits.maxPixels} pixels`;
  if (frames > limits.maxFrames) return `more than ${limits.maxFrames} frames`;
  if (width * frameHeight * frames > limits.maxTotalPixels) {
    return `frames over ${limits.maxTotalPixels} pixels in total`;
  }
  return undefined;
}

/**
 * Renders the variants of a raster asset (M4-04) under keys derived from its content hash and
 * records its dimensions where the row has none. Idempotent: variants are content-derived, so a
 * repeated delivery finds them all and only fills missing dimensions; a partial earlier run is
 * completed. Variants are rendered, stored and released one at a time; each is independent, so
 * one that cannot be encoded (WebP side limit) does not cost the others. SVG and other
 * non-raster types are skipped, and so are bytes that do not decode as the declared type and
 * images over the pixel or frame limits, since retrying cannot help.
 */
export async function generateImageVariants(
  deps: ImageVariantsDeps,
  assetId: string,
): Promise<ImageVariantsResult> {
  const limits = deps.limits ?? DEFAULT_IMAGE_LIMITS;
  const [asset] = await deps.db
    .select({
      workspaceId: assets.workspaceId,
      mime: assets.mime,
      sha256: assets.sha256,
      storageKey: assets.storageKey,
      width: assets.width,
      height: assets.height,
    })
    .from(assets)
    .where(eq(assets.id, assetId));
  if (!asset) return { status: "skipped", reason: "asset-missing" };
  const format = RASTER_FORMATS[asset.mime];
  if (!format) return { status: "skipped", reason: "not-raster" };

  const missing: { variant: AssetVariant; key: string }[] = [];
  for (const variant of ASSET_VARIANTS) {
    const key = assetVariantKey(asset.workspaceId, asset.sha256, variant);
    if (!(await deps.storage.head(key))) missing.push({ variant, key });
  }
  if (missing.length === 0 && asset.width !== null && asset.height !== null) {
    return { status: "skipped", reason: "up-to-date" };
  }

  const body = await deps.storage.get(asset.storageKey);
  if (!body) return { status: "skipped", reason: "source-missing" };
  const source = await readAll(body);

  let metadata;
  try {
    // Reads the header only: nothing is decoded before the limits are checked.
    metadata = await open(source, false).metadata();
  } catch {
    return { status: "skipped", reason: "undecodable" };
  }
  if (metadata.format !== format) return { status: "skipped", reason: "undecodable" };
  // Animated images stack their frames vertically.
  const frames = metadata.pages ?? 1;
  const frameHeight = metadata.pageHeight ?? metadata.height;
  const rotated = (metadata.orientation ?? 1) >= 5;
  const width = rotated ? frameHeight : metadata.width;
  const height = rotated ? metadata.width : frameHeight;
  await recordDimensions(deps.db, assetId, width, height);

  const tooLarge = overLimit(metadata.width, frameHeight, frames, limits);
  if (tooLarge) return { status: "skipped", reason: "too-large", detail: tooLarge, width, height };

  const written: AssetVariant[] = [];
  const skipped: VariantSkip[] = [];
  for (const { variant, key } of missing) {
    if (variant === "webp" && Math.max(width, height) > WEBP_MAX_SIDE) {
      skipped.push({ variant, reason: "output-too-large" });
      continue;
    }
    let rendition: Buffer;
    try {
      rendition = await render(source, limits, variant, format);
    } catch {
      skipped.push({ variant, reason: "render-failed" });
      continue;
    }
    await deps.storage.put(key, rendition, variant === "webp" ? "image/webp" : asset.mime);
    written.push(variant);
  }
  // The header was readable but no rendering could decode the pixels: the source is damaged.
  if (written.length === 0 && skipped.some((skip) => skip.reason === "render-failed")) {
    return { status: "skipped", reason: "undecodable" };
  }
  return { status: "processed", width, height, written, skipped };
}

/** Fills the dimensions the row is missing, keeping any it has. */
async function recordDimensions(db: Db, assetId: string, width: number, height: number) {
  await db
    .update(assets)
    .set({
      width: sql`coalesce(${assets.width}, ${width})`,
      height: sql`coalesce(${assets.height}, ${height})`,
    })
    .where(and(eq(assets.id, assetId), or(isNull(assets.width), isNull(assets.height))));
}
