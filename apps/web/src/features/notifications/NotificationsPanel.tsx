import { useState, type ReactNode } from "react";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useLocale, useT } from "../../i18n/hooks";
import { nameColor } from "../../locks/holder";
import {
  createLockRequestApi,
  isStaleRequest,
  requestExpired,
} from "../../locks/lock-requests-api";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import { Avatar, Badge, Button, cx, EmptyState, Icon, useToast } from "../../ui";
import {
  describeNotification,
  REF_SLOT,
  WHO_SLOT,
  type NotificationCategory,
  type NotificationView,
} from "./notification-kinds";
import { useNotifications } from "./useNotifications";
import type { Notification } from "@virta/schema/notifications";
import "./notifications.css";

export const NOTIFICATIONS_PANEL = "notifications";

type Filter = "all" | "unread" | NotificationCategory;
const FILTERS: readonly Filter[] = ["all", "unread", "locks"];

const DAY_MS = 24 * 60 * 60 * 1000;

/** "4 min ago", "Yesterday"…: relative while recent, a date after a week. */
export function formatWhen(iso: string, locale: string, now: number = Date.now()): string {
  const at = Date.parse(iso);
  const seconds = Math.round((at - now) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(seconds) < 60) return rtf.format(0, "second");
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return rtf.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return rtf.format(hours, "hour");
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 7) return rtf.format(days, "day");
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(at);
}

const isToday = (iso: string, now: number) => {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  return Date.parse(iso) >= start.getTime() && Date.parse(iso) < start.getTime() + DAY_MS;
};

/** The sentence with the person in bold and the object as a chip. */
function Sentence({ view }: { view: NotificationView }) {
  const parts: ReactNode[] = [];
  let key = 0;
  for (const chunk of view.text.split(new RegExp(`(${WHO_SLOT}|${REF_SLOT})`))) {
    if (chunk === WHO_SLOT) parts.push(<b key={key++}>{view.person}</b>);
    else if (chunk === REF_SLOT) {
      parts.push(
        <span key={key++} className="nt-ref">
          {view.ref}
        </span>,
      );
    } else if (chunk !== "") parts.push(chunk);
  }
  return <p className="nt-note__txt">{parts}</p>;
}

function Item({
  notification,
  now,
  onRead,
}: {
  notification: Notification;
  /** When the drawer opened: requests older than their TTL show as expired. */
  now: number;
  onRead: (id: string) => void;
}) {
  const t = useT("common");
  const { locale } = useLocale();
  const api = useApi();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const view = describeNotification(notification, t);
  const unread = notification.readAt === null;
  const expired = view.request !== null && (stale || requestExpired(notification.createdAt, now));
  const request = expired ? null : view.request;
  const resolution = expired ? "expired" : view.resolution;

  const answer = (choice: "accept" | "decline") => {
    if (!request) return;
    setBusy(true);
    createLockRequestApi(api, request.projectId)
      .answer(request.objectId, request.requesterId, choice)
      .then(
        () => {
          toast(
            choice === "accept"
              ? {
                  message: t("locks.handedOver", {
                    page: view.ref ?? "",
                    name: request.requesterName,
                  }),
                  icon: "lock",
                }
              : { message: t("locks.requestDeclinedByYou"), icon: "close" },
          );
        },
        (error: unknown) => {
          if (isStaleRequest(error)) {
            setStale(true);
            toast({ message: t("notifications.requestExpired"), icon: "clock" });
          } else {
            toast({ message: t("notifications.answerFailed"), icon: "warning" });
          }
        },
      )
      .finally(() => {
        setBusy(false);
        onRead(notification.id);
      });
  };

  return (
    <article className={cx("nt-note", unread && "is-unread")}>
      <div className="nt-note__lead">
        {view.person ? (
          <Avatar
            name={view.person}
            initials={initialsOf(view.person, "")}
            color={nameColor(view.person)}
          />
        ) : (
          <span className="nt-note__sys" aria-hidden="true">
            <Icon name={view.icon} />
          </span>
        )}
        <i className={cx("nt-note__k", view.category === "locks" && "is-lock")} aria-hidden="true">
          <Icon name={view.icon} />
        </i>
      </div>
      <div className="nt-note__main">
        <Sentence view={view} />
        {view.quote ? <blockquote className="nt-note__q">{view.quote}</blockquote> : null}
        <div className="nt-note__meta">
          <time dateTime={notification.createdAt}>
            {formatWhen(notification.createdAt, locale)}
          </time>
        </div>
        {request ? (
          <div className="nt-note__acts">
            <Button
              size="sm"
              variant="primary"
              disabled={busy}
              onClick={() => {
                answer("accept");
              }}
            >
              {t("notifications.grant")}
            </Button>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                answer("decline");
              }}
            >
              {t("notifications.decline")}
            </Button>
          </div>
        ) : resolution ? (
          <div className="nt-note__acts">
            <Badge tone={resolution === "accepted" ? "success" : undefined}>
              <Icon
                name={
                  resolution === "accepted" ? "check" : resolution === "expired" ? "clock" : "close"
                }
              />
              {t(`notifications.resolution.${resolution}`)}
            </Badge>
          </div>
        ) : null}
      </div>
      <div className="nt-note__side">
        {unread ? (
          <button
            type="button"
            className="nt-dot is-on"
            aria-label={t("notifications.markRead")}
            title={t("notifications.markRead")}
            onClick={() => {
              onRead(notification.id);
            }}
          >
            <i />
          </button>
        ) : (
          <span className="nt-dot" aria-hidden="true">
            <i />
          </span>
        )}
      </div>
    </article>
  );
}

/** Drawer listing the user's notifications, newest first, grouped by day (mock `notifications`). */
export function NotificationsPanel({ close }: Pick<PanelProps, "close">) {
  const t = useT("common");
  const { state, store } = useNotifications();
  const [filter, setFilter] = useState<Filter>("all");
  // Day groups are computed against when the drawer opened.
  const [now] = useState(() => Date.now());
  const views = state.items.map((n) => ({ n, category: describeNotification(n, t).category }));
  const matches = (f: Filter, item: (typeof views)[number]) =>
    f === "all" ? true : f === "unread" ? item.n.readAt === null : item.category === f;
  const count = (f: Filter) =>
    f === "unread" ? state.unread : views.filter((item) => matches(f, item)).length;
  const shown = views.filter((item) => matches(filter, item)).map((item) => item.n);
  const groups = [
    { key: "today", items: shown.filter((n) => isToday(n.createdAt, now)) },
    { key: "earlier", items: shown.filter((n) => !isToday(n.createdAt, now)) },
  ] as const;
  const onRead = (id: string) => {
    void store?.markRead(id);
  };

  let body: ReactNode;
  if (state.status === "error" && state.items.length === 0) {
    body = (
      <EmptyState
        icon="cloudOff"
        title={t("notifications.loadError")}
        action={
          <Button
            onClick={() => {
              void store?.refresh();
            }}
          >
            {t("notifications.retry")}
          </Button>
        }
      />
    );
  } else if (shown.length === 0) {
    const unread = filter === "unread";
    body = (
      <EmptyState
        icon={unread ? "checkCircle" : "bell"}
        title={t(unread ? "notifications.empty.unreadTitle" : "notifications.empty.allTitle")}
      >
        {t(unread ? "notifications.empty.unreadBody" : "notifications.empty.allBody")}
      </EmptyState>
    );
  } else {
    body = groups.map((group) =>
      group.items.length > 0 ? (
        <section key={group.key} aria-label={t(`notifications.${group.key}`)}>
          <h3 className="nt-day">{t(`notifications.${group.key}`)}</h3>
          {group.items.map((n) => (
            <Item key={n.id} notification={n} now={now} onRead={onRead} />
          ))}
        </section>
      ) : null,
    );
  }

  return (
    <div className="nt-root">
      <div className="nt-head">
        <header className="nt-head__bar">
          <div className="nt-head__t">
            <h2 className="v-modal__title">{t("notifications.title")}</h2>
            <div className="v-modal__sub">
              {state.unread > 0
                ? t("notifications.unreadCount", { count: state.unread })
                : t("notifications.allCaught")}
            </div>
          </div>
          <Button
            size="sm"
            disabled={state.unread === 0}
            onClick={() => {
              void store?.markAllRead();
            }}
          >
            <Icon name="check" />
            {t("notifications.markAllRead")}
          </Button>
          <Button variant="ghost" icon aria-label={t("notifications.close")} onClick={close}>
            <Icon name="close" />
          </Button>
        </header>
        <nav className="nt-filters" aria-label={t("notifications.filters.label")}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              className={cx("nt-fchip", filter === f && "is-active")}
              aria-pressed={filter === f}
              onClick={() => {
                setFilter(f);
              }}
            >
              {t(`notifications.filters.${f}`)}
              {count(f) > 0 ? <span>{count(f)}</span> : null}
            </button>
          ))}
        </nav>
      </div>
      <div className="nt-list">
        {body}
        {state.hasMore && filter === "all" ? (
          <div className="nt-more">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void store?.loadMore();
              }}
            >
              {t("notifications.loadMore")}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

definePanel({
  id: NOTIFICATIONS_PANEL,
  titleKey: "notifications.title",
  icon: "bell",
  placement: "drawer",
  size: "md",
  chromeless: true,
  component: NotificationsPanel,
});
