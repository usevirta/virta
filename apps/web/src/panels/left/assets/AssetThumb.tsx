import { useEffect, useMemo, useState } from "react";
import { useT } from "../../../i18n/hooks";
import { cx, Icon } from "../../../ui";
import { extensionOf } from "./upload-files";
import type { Asset } from "./assets-api";
import type { AssetUrlStore } from "../../../canvas/frame/useAssetResolver";
import type { AssetReference } from "@virta/render/assets";

/** The signed URL of an asset from `store` while mounted; null until it is known (or never). */
export function useAssetUrl(store: AssetUrlStore | null, assetId: string | null): string | null {
  const [, setVersion] = useState(0);
  const reference = useMemo<AssetReference | null>(
    () => (assetId === null ? null : { kind: "id", id: assetId }),
    [assetId],
  );
  useEffect(() => {
    if (!store || !reference) return;
    const consumer = {};
    store.use(consumer, [reference]);
    const off = store.subscribe(() => {
      setVersion((value) => value + 1);
    });
    return () => {
      off();
      store.release(consumer);
    };
  }, [store, reference]);
  if (!store || !reference) return null;
  return store.resolve(reference) ?? null;
}

/**
 * The preview of an asset: the 256px variant of an image (the original for SVG), a specimen for
 * fonts, an icon with the extension for other files. Pending assets show no image yet.
 */
export function AssetThumb({
  asset,
  store,
  className,
}: {
  asset: Asset;
  store: AssetUrlStore | null;
  className?: string;
}) {
  const image = asset.kind === "image" || asset.kind === "icon";
  const url = useAssetUrl(image && asset.status === "ready" ? store : null, asset.id);
  if (image) {
    return (
      <span className={cx("as-thumb", className)}>
        {url ? <img src={url} alt="" loading="lazy" draggable={false} /> : null}
      </span>
    );
  }
  if (asset.kind === "font") {
    return <FontThumb className={className} />;
  }
  return (
    <span className={cx("as-thumb", "as-thumb--file", className)}>
      <Icon name={asset.kind === "video" ? "play" : asset.kind === "file" ? "page" : "code"} />
      <em>.{extensionOf(asset.name)}</em>
    </span>
  );
}

function FontThumb({ className }: { className?: string | undefined }) {
  const t = useT("common");
  return (
    <span className={cx("as-thumb", "as-thumb--font", className)}>
      <b>{t("assets.fontSample")}</b>
    </span>
  );
}
