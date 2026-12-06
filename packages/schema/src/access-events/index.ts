import { z } from "zod";

/**
 * Access change notifications shared by the API (publisher) and the collab server (subscriber).
 * Live connections are authorized once when they open; these events tell long-lived connections
 * to re-authorize after a change that may alter someone's access: logout or session revocation,
 * workspace membership or role changes, guest or per-project override changes, project archive.
 * Server-only: no browser entry point imports this module.
 */

/** Redis pub/sub channel carrying every access change event. */
export const ACCESS_EVENTS_CHANNEL = "access-events";

/**
 * Names who or what is affected, never the new access: receivers re-read the authorization from
 * the source of truth, so a forged or stale event can at most trigger a redundant check. At least
 * one key is set; a missing key widens the scope (a `projectId` alone means everyone on the
 * project, a `userId` alone means every connection of that user).
 */
export const AccessChangedEvent = z
  .object({
    userId: z.uuid().optional(),
    workspaceId: z.uuid().optional(),
    projectId: z.uuid().optional(),
  })
  .refine(
    (event) =>
      event.userId !== undefined ||
      event.workspaceId !== undefined ||
      event.projectId !== undefined,
    { message: "An access event needs at least one of userId, workspaceId, projectId" },
  );
export type AccessChangedEvent = z.infer<typeof AccessChangedEvent>;

/** The subset of a Redis client needed to publish (satisfied by ioredis). */
export interface AccessEventPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

/** The subset of a Redis subscriber connection needed to receive events (satisfied by ioredis). */
export interface AccessEventSubscriber {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
}

/** Validates and publishes one event. Publish only after the change is committed. */
export async function publishAccessChanged(
  redis: AccessEventPublisher,
  event: AccessChangedEvent,
  channel: string = ACCESS_EVENTS_CHANNEL,
): Promise<void> {
  await redis.publish(channel, JSON.stringify(AccessChangedEvent.parse(event)));
}

/** Parses one raw message; anything that is not a valid event is ignored (null). */
export function parseAccessChanged(message: string): AccessChangedEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(message);
  } catch {
    return null;
  }
  const parsed = AccessChangedEvent.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/** Subscribes to access events on a dedicated subscriber connection; returns the unsubscribe. */
export async function subscribeAccessEvents(
  subscriber: AccessEventSubscriber,
  onEvent: (event: AccessChangedEvent) => void,
  channel: string = ACCESS_EVENTS_CHANNEL,
): Promise<() => Promise<void>> {
  const listener = (received: string, message: string) => {
    if (received !== channel) return;
    const event = parseAccessChanged(message);
    if (event !== null) onEvent(event);
  };
  subscriber.on("message", listener);
  await subscriber.subscribe(channel);
  return async () => {
    subscriber.off("message", listener);
    await subscriber.unsubscribe(channel);
  };
}
