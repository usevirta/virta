import { AssetId } from "@virta/schema";
import { useContext } from "react";
import { useYValue } from "../../../collab/useYValue";
import { useT } from "../../../i18n/hooks";
import { useProjectAssets } from "../../../panels/left/assets/assets-store";
import { useAssetUrl } from "../../../panels/left/assets/AssetThumb";
import { useCameraStore, useZoomPercent } from "../../camera-hooks";
import { AssetUrlStoreContext } from "../../frame/useAssetResolver";
import type { NodeRendererProps } from "../../nodes/registry";

export function Image({ box, node }: NodeRendererProps) {
  const t = useT("common");
  const id = useYValue(node, () => AssetId.safeParse(node.get("assetId")).data ?? null);
  const assets = useProjectAssets();
  const original = useContext(AssetUrlStoreContext);
  const pixels =
    ((Math.max(box.w, box.h) * useZoomPercent(useCameraStore())) / 100) * window.devicePixelRatio;
  const store = !assets
    ? original
    : pixels <= 256
      ? assets.thumbs
      : pixels <= 1024
        ? assets.previews
        : (original ?? assets.previews);
  const url = useAssetUrl(store, id ?? null);
  return (
    <foreignObject width={box.w} height={box.h} overflow="visible">
      <div className="wb-image">
        {url ? <img draggable={false} src={url} alt={t("canvas.tools.image")} /> : null}
      </div>
    </foreignObject>
  );
}
