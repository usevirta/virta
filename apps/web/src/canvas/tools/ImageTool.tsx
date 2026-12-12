import { AssetId, newId, type BoardId, type ProjectDocAccessor } from "@virta/schema";
import { createNode } from "@virta/schema/ops";
import { useCallback, useEffect } from "react";
import { useT } from "../../i18n/hooks";
import { useProjectAssets } from "../../panels/left/assets/assets-store";
import { AssetBrowser } from "../../panels/left/assets/AssetsPanel";
import { describeFile } from "../../panels/left/assets/upload-files";
import { useUpload } from "../../panels/left/assets/useUpload";
import { Modal, useToast } from "../../ui";
import { useCameraStore } from "../camera-hooks";
import { placeInSection } from "../containers/group-ops";
import { clientToScreen, screenToBoard, type Point } from "../coords";
import type { Asset } from "../../panels/left/assets/assets-api";
import type { SelectionStore } from "../selection/selection-store";

export function ImageTool({
  readOnly,
  project,
  boardId,
  selection,
  surface,
  point,
  close,
}: {
  readOnly: boolean;
  project: ProjectDocAccessor;
  boardId: BoardId;
  selection: SelectionStore;
  surface: HTMLElement | null;
  point: Point | null;
  close: () => void;
}) {
  const assets = useProjectAssets();
  const canEdit = !readOnly && assets?.canEdit;
  const { upload } = useUpload(assets);
  const camera = useCameraStore();
  const t = useT("common");
  const toast = useToast();
  const place = useCallback(
    (asset: Asset | null, at: Point) => {
      const id = AssetId.safeParse(asset?.id);
      if (!asset || asset.kind !== "image" || !id.success) {
        toast({ message: t("whiteboard.imageError"), icon: "error" });
        return;
      }
      const width = asset.width || 320,
        height = asset.height || 240;
      const scale = Math.min(1, 800 / Math.max(width, height));
      const node = placeInSection(project, boardId, () =>
        createNode(project, boardId, {
          id: newId<"NodeId">(),
          type: "image",
          assetId: id.data,
          ...at,
          w: width * scale,
          h: height * scale,
          locked: false,
          rotation: 0,
        }),
      );
      selection.set([node.id]);
    },
    [project, boardId, selection, t, toast],
  );
  useEffect(() => {
    const root = surface?.closest<HTMLElement>(".cv");
    if (!root) return;
    let active = true;
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        e.dataTransfer.dropEffect = canEdit ? "copy" : "none";
      }
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (!canEdit) return;
      const files = Array.from(e.dataTransfer.files).filter(
        (file) => describeFile(file.name)?.kind === "image",
      );
      const at = screenToBoard(
        clientToScreen({ x: e.clientX, y: e.clientY }, root.getBoundingClientRect()),
        camera.getSnapshot(),
      );
      void upload(files).then((results) => {
        if (active)
          results.forEach((asset, i) => {
            place(asset, { x: at.x + i * 24, y: at.y + i * 24 });
          });
      });
    };
    root.addEventListener("dragover", over);
    root.addEventListener("drop", drop);
    return () => {
      active = false;
      root.removeEventListener("dragover", over);
      root.removeEventListener("drop", drop);
    };
  }, [surface, canEdit, camera, upload, place]);
  if (!canEdit || !point) return null;
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("assets.picker.title")}
      description={t("assets.picker.hint")}
      size="lg"
      className="as-picker"
    >
      <AssetBrowser
        assets={assets}
        kinds={["image"]}
        onOpen={(asset) => {
          place(asset, point);
          close();
        }}
      />
    </Modal>
  );
}
