import {
  LOCK_FORCE_RELEASED,
  LOCK_REQUEST,
  LOCK_REQUEST_ACCEPTED,
  LOCK_REQUEST_DECLINED,
  LockAnswerPayload,
  LockForceReleasedPayload,
  LockRequestPayload,
  type Notification,
} from "@virta/schema/notifications";
import type { useT } from "../../i18n/hooks";
import type { IconName } from "../../ui";

/** Filter chips of the drawer; a category groups kinds. */
export type NotificationCategory = "locks" | "other";

/** How one notification reads in the list, whatever its kind. */
export type NotificationView = {
  category: NotificationCategory;
  /** Small badge on the avatar. */
  icon: IconName;
  /** The person it is about; a system tile when null. */
  person: string | null;
  /**
   * The sentence, with `{{who}}` (the person, bold) and `{{ref}}` (the object, chip) left as
   * slots for the renderer.
   */
  text: string;
  ref: string | null;
  quote: string | null;
  /** A lock request the user can still answer. */
  request: LockRequestPayload | null;
  /** How an answered request ended. */
  resolution: LockRequestPayload["resolution"] | null;
};

type T = ReturnType<typeof useT>;

/** Slots kept in the translated sentence; the renderer splits on them. */
export const WHO_SLOT = "";
export const REF_SLOT = "";
const SLOTS = { who: WHO_SLOT, ref: REF_SLOT };

const pageRef = (t: T, payload: { pageName: string | null; projectName: string }) =>
  payload.pageName ?? t("notifications.kinds.pageIn", { project: payload.projectName });

/**
 * Renderer per `kind` with localized text. Kinds this client does not know (newer servers,
 * malformed payloads) read as a generic notification.
 */
export function describeNotification(notification: Notification, t: T): NotificationView {
  const base = { quote: null, request: null, resolution: null } as const;
  switch (notification.kind) {
    case "comment.mention":
    case "comment.reply": {
      const project = notification.payload["projectName"];
      if (typeof project !== "string") break;
      return {
        ...base,
        category: "other",
        icon: "bell",
        person: null,
        text:
          notification.kind === "comment.mention"
            ? t("accountAlerts.mentionNotice", SLOTS)
            : t("accountAlerts.replyNotice", SLOTS),
        ref: project,
      };
    }
    case LOCK_REQUEST: {
      const p = LockRequestPayload.safeParse(notification.payload);
      if (!p.success) break;
      return {
        ...base,
        category: "locks",
        icon: "lock",
        person: p.data.requesterName,
        text: t("notifications.kinds.lockRequest", SLOTS),
        ref: pageRef(t, p.data),
        quote: p.data.message,
        request: p.data.resolution === undefined ? p.data : null,
        resolution: p.data.resolution ?? null,
      };
    }
    case LOCK_REQUEST_ACCEPTED:
    case LOCK_REQUEST_DECLINED: {
      const p = LockAnswerPayload.safeParse(notification.payload);
      if (!p.success) break;
      const accepted = notification.kind === LOCK_REQUEST_ACCEPTED;
      return {
        ...base,
        category: "locks",
        icon: accepted ? "unlock" : "lock",
        person: p.data.holderName,
        text: t(
          accepted ? "notifications.kinds.lockAccepted" : "notifications.kinds.lockDeclined",
          SLOTS,
        ),
        ref: pageRef(t, p.data),
      };
    }
    case LOCK_FORCE_RELEASED: {
      const p = LockForceReleasedPayload.safeParse(notification.payload);
      if (!p.success) break;
      return {
        ...base,
        category: "locks",
        icon: "key",
        person: p.data.byName,
        text: t("notifications.kinds.lockForceReleased", SLOTS),
        ref: pageRef(t, p.data),
      };
    }
  }
  return {
    ...base,
    category: "other",
    icon: "bell",
    person: null,
    text: t("notifications.kinds.generic"),
    ref: null,
  };
}
