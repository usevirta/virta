import { useSyncExternalStore } from "react";
import { flowTargetFrame, frameTitle } from "../canvas/prototype/flow-labels";
import { useT } from "../i18n/hooks";
import { Button, Modal } from "../ui";
import type { DeleteRequests } from "./node-ops";
import "./doc.css";

/**
 * The warning shown before a delete that takes prototype links along (02 · Deletions): it lists
 * the flows coming in or going out and the starting points that will go with the frames.
 */
export function FrameDeleteDialog({ requests }: { requests: DeleteRequests }) {
  const t = useT("common");
  const pending = useSyncExternalStore(requests.subscribe, requests.getSnapshot);
  if (!pending) return null;
  const { project, boardId, impact } = pending;
  const name = (frameId: string) =>
    frameTitle(project, boardId, frameId) || t("prototype.untitledFrame");
  const target = (flow: (typeof impact.flows)[number]) => {
    const frameId = flowTargetFrame(flow);
    if (frameId !== null) return name(frameId);
    return "action" in flow.to ? t(`prototype.action.${flow.to.action}`) : "";
  };
  return (
    <Modal
      open
      size="sm"
      title={t("prototype.deleteWarning.title", { count: impact.nodes.length })}
      onOpenChange={(open) => {
        if (!open) requests.cancel();
      }}
      footer={
        <>
          <Button onClick={requests.cancel}>{t("actions.cancel")}</Button>
          <Button variant="danger" onClick={requests.confirm}>
            {t("prototype.deleteWarning.confirm")}
          </Button>
        </>
      }
    >
      <p>{t("prototype.deleteWarning.body", { count: impact.nodes.length })}</p>
      {impact.flows.length > 0 ? (
        <>
          <h4 className="dd-head">
            {t("prototype.deleteWarning.flows", { count: impact.flows.length })}
          </h4>
          <ul className="dd-list" aria-label={t("prototype.deleteWarning.flowsLabel")}>
            {impact.flows.map((flow) => (
              <li key={flow.id}>
                {t("prototype.flowRoute", { from: name(flow.from.frameId), to: target(flow) })}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {impact.startingPoints.length > 0 ? (
        <>
          <h4 className="dd-head">
            {t("prototype.deleteWarning.starts", { count: impact.startingPoints.length })}
          </h4>
          <ul className="dd-list" aria-label={t("prototype.deleteWarning.startsLabel")}>
            {impact.startingPoints.map((start) => (
              <li key={start.id}>{start.name}</li>
            ))}
          </ul>
        </>
      ) : null}
    </Modal>
  );
}
