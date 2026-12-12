import { useEffect, useRef, useSyncExternalStore } from "react";
import { branchPage, type BranchContext } from "../../collab/page-branches";
import { useT } from "../../i18n/hooks";
import { getPanel, isPanelOpen, openPanel } from "../../shell/panels/registry";
import { Button, cx, Icon, Menu, type IconName } from "../../ui";
import { BRANCH_PANEL } from "../pages/BranchChooser";
import type { Draft } from "../../collab/offline";
import type { ConnectionStatus } from "../../collab/provider";

const HISTORY = "versions.history";
const ICONS: Record<ConnectionStatus, IconName> = {
  connecting: "cloud",
  synced: "cloud",
  syncing: "cloud",
  offline: "cloudOff",
};
const empty: Draft[] = [];
const noDrafts = () => empty;
const idle = () => () => undefined;

export function SyncChip({
  status,
  branches,
  storageFailed,
}: {
  status: ConnectionStatus;
  branches?: BranchContext;
  storageFailed?: boolean;
}) {
  const t = useT("common");
  const items = useSyncExternalStore(
    branches?.drafts.subscribe ?? idle,
    branches?.drafts.getSnapshot ?? noDrafts,
  );
  const first = items[0];
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (!first || !branches || first.id === shown.current || isPanelOpen(BRANCH_PANEL)) return;
    shown.current = first.id;
    openPanel(BRANCH_PANEL, { ...branches, draft: first });
  }, [first, branches]);
  const detail = storageFailed ? t("branch.storage") : t(`editor.sync.${status}.detail`);
  const label = storageFailed
    ? t("branch.storageLabel")
    : first
      ? t("branch.available")
      : t(`editor.sync.${status}.label`);
  const history = getPanel(HISTORY);
  return (
    <Menu
      placement="bottom-end"
      items={[
        { heading: detail },
        {
          label: t("branch.history"),
          icon: "history",
          disabled: !history,
          onSelect: () => openPanel(HISTORY),
        },
        {
          label: t("branch.resolve"),
          icon: "cloudOff",
          disabled: !first,
          items:
            items.length > 1 && branches
              ? items.map((draft, index) => ({
                  label: t("branch.item", {
                    name:
                      branchPage(branches.ops.project, draft.docId)?.name ?? t("branch.removed"),
                    index: index + 1,
                  }),
                  onSelect: () => openPanel(BRANCH_PANEL, { ...branches, draft }),
                }))
              : undefined,
          onSelect: () => openPanel(BRANCH_PANEL, { ...branches, draft: first }),
        },
      ]}
      trigger={
        <Button
          variant="ghost"
          title={detail}
          aria-label={label}
          className={cx("ed-sync", `ed-sync--${first || storageFailed ? "offline" : status}`)}
        >
          <Icon name={storageFailed ? "warning" : first ? "cloudOff" : ICONS[status]} />
          <span role="status">{label}</span>
        </Button>
      }
    />
  );
}
