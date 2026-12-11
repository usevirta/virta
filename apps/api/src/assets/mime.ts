import type { Config } from "../config/config";
import type { assetKind } from "@virta/schema/db";

export type AssetKind = (typeof assetKind.enumValues)[number];

export const SVG_MIME = "image/svg+xml";

/** Raster image types the worker turns into variants (thumbnail 256, 1024, webp). */
const RASTER_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"];

/**
 * Accepted media types per asset kind (09 · Types). Only canonical types are accepted; clients
 * normalise what the browser reports (often empty for fonts) from the file extension.
 */
export const ALLOWED_MIMES: Record<AssetKind, readonly string[]> = {
  image: [...RASTER_IMAGE_MIMES, SVG_MIME],
  font: ["font/woff2", "font/woff", "font/ttf", "font/otf"],
  icon: [SVG_MIME],
  video: ["video/mp4", "video/webm"],
  file: ["application/json", "application/pdf"],
  script: ["text/javascript"],
  style: ["text/css"],
};

export function isAllowedMime(kind: AssetKind, mime: string): boolean {
  return ALLOWED_MIMES[kind].includes(mime);
}

export function isRasterImage(mime: string): boolean {
  return RASTER_IMAGE_MIMES.includes(mime);
}

/** Largest accepted upload for `kind`, from configuration. */
export function maxAssetBytes(config: Config, kind: AssetKind): number {
  const limits: Record<AssetKind, number> = {
    image: config.ASSET_MAX_BYTES_IMAGE,
    font: config.ASSET_MAX_BYTES_FONT,
    icon: config.ASSET_MAX_BYTES_ICON,
    video: config.ASSET_MAX_BYTES_VIDEO,
    file: config.ASSET_MAX_BYTES_FILE,
    script: config.ASSET_MAX_BYTES_SCRIPT,
    style: config.ASSET_MAX_BYTES_STYLE,
  };
  return limits[kind];
}
