import { z } from "zod";

/**
 * In-app notifications contract shared by the API and the browser (02 · `notifications`). A
 * notification is a row with a `kind` and a free `payload`; known kinds have a payload schema so
 * the UI can render them, unknown kinds still render as a generic item.
 */

/** Redis pub/sub channel (after the deployment prefix) that fans notifications out to every API instance. */
export const NOTIFICATIONS_CHANNEL = "notifications";

/** WebSocket path of the notifications gateway on the API server. */
export const NOTIFICATIONS_SOCKET_PATH = "/notifications/ws";

export const NotificationKind = z.string().min(1).max(64);

export const Notification = z.object({
  id: z.uuid(),
  kind: NotificationKind,
  payload: z.record(z.string(), z.unknown()),
  /** ISO timestamp; null while unread. */
  readAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});
export type Notification = z.infer<typeof Notification>;

export const NotificationPage = z.object({
  items: z.array(Notification),
  /** Opaque cursor of the next (older) page; null on the last one. */
  nextCursor: z.string().nullable(),
  /** Unread notifications of the user, all pages included. */
  unread: z.number().int().min(0),
});
export type NotificationPage = z.infer<typeof NotificationPage>;

/**
 * Server → browser messages on the notifications socket. `ready` says the socket is registered:
 * from then on nothing is missed, so a client lists after it. `notification` adds a new one or
 * replaces one with the same id (e.g. a lock request that was answered); `read` marks some
 * (`ids`) or all (`ids: null`) as read, so every tab of the user stays in step.
 */
export const NotificationSocketMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ready") }),
  z.object({ type: z.literal("notification"), notification: Notification }),
  z.object({ type: z.literal("read"), ids: z.array(z.uuid()).nullable() }),
]);
export type NotificationSocketMessage = z.infer<typeof NotificationSocketMessage>;

/** Close code of a notifications socket without a valid session (4000-4999: application codes). */
export const NOTIFICATIONS_UNAUTHENTICATED_CLOSE = 4401;

/* ---------- Known kinds ---------- */

/** Someone asks the holder of a page lock for control (10 · Multiplayer). */
export const LOCK_REQUEST = "lock.request";
/** The holder handed the lock over to the requester. */
export const LOCK_REQUEST_ACCEPTED = "lock.request_accepted";
/** The holder declined the request. */
export const LOCK_REQUEST_DECLINED = "lock.request_declined";
/** An admin force released a lock this user held. */
export const LOCK_FORCE_RELEASED = "lock.force_released";

const LockTarget = z.object({
  projectId: z.uuid(),
  /** `docs.id` of the page (or component) source document. */
  objectId: z.uuid(),
  projectName: z.string(),
  /** Page name as the requester's client knew it; null when unknown. */
  pageName: z.string().nullable(),
});

/** How long a control request waits for the holder's answer before it expires. */
export const LOCK_REQUEST_TTL_SECONDS = 300;

export const LockRequestResolution = z.enum(["accepted", "declined", "cancelled"]);
export type LockRequestResolution = z.infer<typeof LockRequestResolution>;

export const LockRequestPayload = LockTarget.extend({
  requesterId: z.uuid(),
  requesterName: z.string(),
  message: z.string().nullable(),
  /** Set once the request is answered or withdrawn. */
  resolution: LockRequestResolution.optional(),
});
export type LockRequestPayload = z.infer<typeof LockRequestPayload>;

export const LockAnswerPayload = LockTarget.extend({ holderName: z.string() });
export type LockAnswerPayload = z.infer<typeof LockAnswerPayload>;

export const LockForceReleasedPayload = LockTarget.extend({ byName: z.string() });
export type LockForceReleasedPayload = z.infer<typeof LockForceReleasedPayload>;
