import type { Config } from "../config/config";
import type { AssetKind } from "@virta/schema/asset-mime";
export * from "@virta/schema/asset-mime";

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
