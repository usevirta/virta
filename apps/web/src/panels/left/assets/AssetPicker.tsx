import { useState } from "react";
import { useT } from "../../../i18n/hooks";
import { Button, Icon, Modal } from "../../../ui";
import { type KindFilter } from "./asset-helpers";
import { useProjectAssets } from "./assets-store";
import { AssetBrowser } from "./AssetsPanel";

/** The reference written when an asset is picked: always by id (`asset://<id>`). */
export const pickedReference = (assetId: string) => `asset://${assetId}`;

/**
 * A button opening the asset picker (09 · References), for fields that take an asset: `src` in
 * Content, the background image in Appearance. Picking writes `asset://<id>`. Renders nothing
 * outside an editor, where there are no project assets.
 */
export function AssetPickerButton({
  onPick,
  disabled,
  kinds = ["image"],
}: {
  onPick: (reference: string) => void;
  disabled?: boolean;
  kinds?: readonly KindFilter[];
}) {
  const t = useT("common");
  const assets = useProjectAssets();
  const [open, setOpen] = useState(false);
  if (!assets) return null;
  return (
    <>
      <Button
        icon
        variant="ghost"
        size="sm"
        aria-label={t("assets.picker.open")}
        tip={t("assets.picker.open")}
        disabled={disabled}
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon name="asset" />
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={t("assets.picker.title")}
        description={t("assets.picker.hint")}
        size="lg"
        className="as-picker"
      >
        {open ? (
          <AssetBrowser
            assets={assets}
            kinds={kinds}
            onOpen={(asset) => {
              onPick(pickedReference(asset.id));
              setOpen(false);
            }}
          />
        ) : null}
      </Modal>
    </>
  );
}
