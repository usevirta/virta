import {
  deleteSnapshot,
  framesShowingSnapshot,
  readSnapshot,
  type SnapshotFramesChoice,
} from "@virta/schema/ops";
import { useEffect, useState } from "react";
import { frameTitle } from "../../canvas/prototype/flow-labels";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Modal, Segmented } from "../../ui";
import type { ProjectDocAccessor, SnapshotId } from "@virta/schema";
import "../../doc/doc.css";
import "./DeleteSnapshotDialog.css";

type Props = {
  project: ProjectDocAccessor;
  snapshotId: SnapshotId;
  /** Called once the dialog is dismissed or the snapshot deleted. */
  onClose: () => void;
};

const sameJson = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Confirmation before deleting a snapshot (02 · Deletions): when frames show it, the user chooses
 * whether they go back to the page's default state or are deleted along with it. One undo step.
 */
export function DeleteSnapshotDialog({ project, snapshotId, onClose }: Props) {
  const t = useT("common");
  const [choice, setChoice] = useState<SnapshotFramesChoice>("default");
  const name = useYValue(project.snapshots.y, () => readSnapshot(project, snapshotId)?.name);
  // Frames live on the boards: the list follows them while the dialog is open.
  const frames =
    useYValue(project.boards.y, () => framesShowingSnapshot(project, snapshotId), sameJson) ?? [];
  const gone = name === undefined;
  // Deleted meanwhile (by a peer): the dialog is done, and stays closed if the delete is undone.
  useEffect(() => {
    if (gone) onClose();
  }, [gone, onClose]);
  if (gone) return null;
  const count = frames.length;
  const confirm = () => {
    deleteSnapshot(project, snapshotId, count > 0 ? choice : "default");
    onClose();
  };
  return (
    <Modal
      open
      size="sm"
      title={t("snapshots.deleteDialog.title", { name })}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose}>{t("actions.cancel")}</Button>
          <Button variant="danger" onClick={confirm}>
            {t("snapshots.deleteDialog.confirm")}
          </Button>
        </>
      }
    >
      {count === 0 ? (
        <p>{t("snapshots.deleteDialog.unused")}</p>
      ) : (
        <>
          <p>{t("snapshots.deleteDialog.body", { count })}</p>
          <Segmented
            block
            className="sd-choice"
            aria-label={t("snapshots.deleteDialog.choice")}
            value={choice}
            onValueChange={setChoice}
            options={[
              { value: "default", label: t("snapshots.deleteDialog.toDefault") },
              { value: "delete", label: t("snapshots.deleteDialog.deleteFrames", { count }) },
            ]}
          />
          <h4 className="dd-head">{t("snapshots.deleteDialog.frames", { count })}</h4>
          <ul className="dd-list" aria-label={t("snapshots.deleteDialog.framesLabel")}>
            {frames.map((frame) => (
              <li key={`${frame.boardId}/${frame.nodeId}`}>
                {frame.name ||
                  frameTitle(project, frame.boardId, frame.nodeId) ||
                  t("prototype.untitledFrame")}
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
