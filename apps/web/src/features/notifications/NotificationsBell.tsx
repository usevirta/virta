import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import { ToolButton } from "../../ui";
import { NOTIFICATIONS_PANEL } from "./NotificationsPanel";
import { useNotifications } from "./useNotifications";
import "./notifications.css";

/** Caps the count drawn on the bell; the accessible name keeps the exact number. */
const MAX_SHOWN = 99;

/** The bell of the top bar (Classic) and people pill (Focus) with the unread count (mock `.v-bell`). */
export function NotificationsBell() {
  const t = useT("common");
  const { state } = useNotifications();
  const label =
    state.unread > 0
      ? t("notifications.bellUnread", { count: state.unread })
      : t("notifications.bell");
  return (
    <span className="nt-bell">
      <ToolButton
        icon="bell"
        label={label}
        onClick={() => {
          openPanel(NOTIFICATIONS_PANEL);
        }}
      />
      {state.unread > 0 ? (
        <span className="nt-bell__dot" aria-hidden="true">
          {state.unread > MAX_SHOWN ? `${MAX_SHOWN}+` : state.unread}
        </span>
      ) : null}
    </span>
  );
}
