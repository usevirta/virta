import { useT } from "../../i18n/hooks";
import { cx, Icon, Tooltip, type IconName } from "../../ui";
import type { ConnectionStatus } from "../../collab/provider";

const ICONS: Record<ConnectionStatus, IconName> = {
  connecting: "cloud",
  synced: "cloud",
  syncing: "cloud",
  offline: "cloudOff",
};

/** Connection and save state of the open document, the chip of the shell's save indicator. */
export function SyncChip({ status }: { status: ConnectionStatus }) {
  const t = useT("common");
  return (
    <Tooltip content={t(`editor.sync.${status}.detail`)} placement="bottom">
      <span role="status" tabIndex={0} className={cx("ed-sync", `ed-sync--${status}`)}>
        <Icon name={ICONS[status]} />
        <span>{t(`editor.sync.${status}.label`)}</span>
      </span>
    </Tooltip>
  );
}
