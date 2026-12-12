import {
  AssetId,
  FrameNode,
  Page,
  type BoardId,
  type NodeId,
  type PageId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { addPageAttachment, removePageAttachment, type PageOpsContext } from "@virta/schema/ops";
import { useRef } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Icon, List, Row, RowEnd, RowMeta, Section } from "../../ui";
import { KIND_ICON, useBytes, useCopyReference } from "../left/assets/asset-helpers";
import { referenceOf, useAssetsSnapshot, useProjectAssets } from "../left/assets/assets-store";
import { UploadRows } from "../left/assets/UploadRows";
import { useUpload } from "../left/assets/useUpload";
import "./right.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  /** Page operations bound to the project and the user's role. */
  pageOps: PageOpsContext;
  /** Viewers see the attachments and copy their references, without changing them. */
  readOnly?: boolean;
};

const sameList = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === b || (a !== null && b !== null && a.join() === b.join());

/** The page a frame shows and its attachments; null when the frame or the page is gone. */
function usePageAttachments(project: ProjectDocAccessor, boardId: BoardId, frameId: NodeId) {
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  // The frame may switch to another page: follow it.
  const pageId =
    useYValue(node, () => {
      const frame = FrameNode.safeParse(node?.toJSON());
      return frame.success ? frame.data.pageId : null;
    }) ?? null;
  const attachments =
    useYValue(
      project.pages.y,
      () => {
        if (pageId === null) return null;
        const page = Page.pick({ attachments: true }).safeParse(project.pages.get(pageId));
        // Peers adding the same file at once may list it twice: it is shown once.
        return page.success ? [...new Set(page.data.attachments)] : null;
      },
      sameList,
    ) ?? null;
  return { pageId, attachments };
}

/**
 * Attachments of the page a selected frame shows (04 · Page structure): files the page reads
 * through `asset://` references, such as JSON data. Uploads go through the assets upload flow,
 * then the new asset is attached; each row copies the reference or detaches the file (the asset
 * stays in the project).
 */
export function PageAttachments({ project, boardId, frameId, pageOps, readOnly = false }: Props) {
  const t = useT("common");
  const bytes = useBytes();
  const copy = useCopyReference();
  const assets = useProjectAssets();
  const snapshot = useAssetsSnapshot(assets);
  const { upload, uploads, dismiss, cancel } = useUpload(assets);
  const fileInput = useRef<HTMLInputElement>(null);
  const { pageId, attachments } = usePageAttachments(project, boardId, frameId);
  if (pageId === null || attachments === null) return null;
  const canAttach = !readOnly && assets !== null && assets.canEdit;

  const attach = async (target: PageId, files: readonly File[]) => {
    for (const created of await upload(files)) {
      const id = AssetId.safeParse(created?.id);
      if (id.success) addPageAttachment(pageOps, target, id.data);
    }
  };

  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="link" size="sm" />
          {t("attachments.section")}
        </span>
      }
      aria-label={t("attachments.section")}
    >
      {attachments.length === 0 && uploads.length === 0 ? (
        <p className="v-micro pga-empty">{t("attachments.empty")}</p>
      ) : null}
      {attachments.length > 0 ? (
        <List className="pga-list" role="list" aria-label={t("attachments.section")}>
          {attachments.map((assetId) => {
            const asset = snapshot.assets.find((entry) => entry.id === assetId);
            const reference = referenceOf(snapshot, assetId);
            return (
              <Row
                key={assetId}
                className="pga-row"
                role="listitem"
                icon={asset ? KIND_ICON[asset.kind] : "warning"}
                aria-label={asset?.name ?? t("attachments.missing")}
              >
                <span className="v-row__label v-ellipsis" title={reference}>
                  {asset?.name ?? t("attachments.missing")}
                </span>
                {asset ? <RowMeta>{bytes(asset.size)}</RowMeta> : null}
                <RowEnd>
                  <Button
                    icon
                    variant="ghost"
                    size="sm"
                    aria-label={t("assets.copyRef")}
                    tip={t("assets.copyRef")}
                    onClick={() => {
                      copy(reference);
                    }}
                  >
                    <Icon name="copy" />
                  </Button>
                  {readOnly ? null : (
                    <Button
                      icon
                      variant="ghost"
                      size="sm"
                      aria-label={t("attachments.remove", {
                        name: asset?.name ?? t("attachments.missing"),
                      })}
                      tip={t("attachments.removeTip")}
                      onClick={() => {
                        removePageAttachment(pageOps, pageId, assetId);
                      }}
                    >
                      <Icon name="minus" />
                    </Button>
                  )}
                </RowEnd>
              </Row>
            );
          })}
        </List>
      ) : null}
      {uploads.length > 0 ? (
        <div className="pga-uploads">
          <UploadRows uploads={uploads} onDismiss={dismiss} onCancel={cancel} />
        </div>
      ) : null}
      {canAttach ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="fp-link"
            onClick={() => {
              fileInput.current?.click();
            }}
          >
            <Icon name="upload" size="sm" />
            {t("attachments.add")}
          </Button>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            data-testid="page-attachments-file"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              if (files.length > 0) void attach(pageId, files);
            }}
          />
        </>
      ) : null}
    </Section>
  );
}
