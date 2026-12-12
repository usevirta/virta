import { z } from "zod";
import { ASSET_ALIAS_PATTERN } from "../storage/keys";

/**
 * Project events: changes outside the collab documents that open editors must react to, such as
 * a project asset alias created, repointed, renamed or removed (09 · References). The API
 * publishes them on Redis after the change is committed; the collab server relays each one to the
 * connections of the project's root document as a stateless message, which the web app handles.
 * Events carry names only, never data the receiver could not read anyway: a client re-reads what
 * changed through the API with its own access.
 */

/** Redis pub/sub channel carrying every project event. */
export const PROJECT_EVENTS_CHANNEL = "project-events";

/** Aliases whose target changed (created, repointed, renamed from or to, deleted). */
export const AssetAliasesChanged = z.object({
  type: z.literal("asset_aliases"),
  aliases: z.array(z.string().regex(ASSET_ALIAS_PATTERN)).min(1).max(100),
});
export type AssetAliasesChanged = z.infer<typeof AssetAliasesChanged>;

/**
 * Events may have been missed (the collab server's Redis subscriber reconnected, or the client
 * did): everything derived from project events must be read again.
 */
export const ProjectResync = z.object({ type: z.literal("resync") });
export type ProjectResync = z.infer<typeof ProjectResync>;

export const ThreadChanged = z.object({
  type: z.literal("thread"),
  threadId: z.uuid(),
  action: z.enum(["created", "replied", "resolved", "reopened", "edited", "deleted", "reaction"]),
});
export type ThreadChanged = z.infer<typeof ThreadChanged>;

export const ProjectEvent = z.discriminatedUnion("type", [
  AssetAliasesChanged,
  ThreadChanged,
  ProjectResync,
]);
export type ProjectEvent = z.infer<typeof ProjectEvent>;

/** What travels on the Redis channel: the event and the project it belongs to. */
export const ProjectEventEnvelope = z.object({ projectId: z.uuid(), event: ProjectEvent });
export type ProjectEventEnvelope = z.infer<typeof ProjectEventEnvelope>;

/** The stateless collab message relaying one event on the project's root document. */
export const CollabProjectEventMessage = z.object({
  type: z.literal("project_event"),
  event: ProjectEvent,
});
export type CollabProjectEventMessage = z.infer<typeof CollabProjectEventMessage>;

/** The subset of a Redis client needed to publish (satisfied by ioredis). */
export interface ProjectEventPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

/** The subset of a Redis subscriber connection needed to receive events (satisfied by ioredis). */
export interface ProjectEventSubscriber {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
}

function parseJson<T>(schema: z.ZodType<T>, message: string): T | null {
  let json: unknown;
  try {
    json = JSON.parse(message);
  } catch {
    return null;
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/** Validates and publishes one event. Publish only after the change is committed. */
export async function publishProjectEvent(
  redis: ProjectEventPublisher,
  envelope: ProjectEventEnvelope,
  channel: string = PROJECT_EVENTS_CHANNEL,
): Promise<void> {
  await redis.publish(channel, JSON.stringify(ProjectEventEnvelope.parse(envelope)));
}

/** Parses one raw Redis message; anything that is not a valid envelope is ignored (null). */
export function parseProjectEventEnvelope(message: string): ProjectEventEnvelope | null {
  return parseJson(ProjectEventEnvelope, message);
}

/** Parses one stateless collab payload; anything that is not a project event is null. */
export function parseCollabProjectEvent(payload: string): ProjectEvent | null {
  return parseJson(CollabProjectEventMessage, payload)?.event ?? null;
}

/** Subscribes to project events on a dedicated subscriber connection; returns the unsubscribe. */
export async function subscribeProjectEvents(
  subscriber: ProjectEventSubscriber,
  onEvent: (envelope: ProjectEventEnvelope) => void,
  channel: string = PROJECT_EVENTS_CHANNEL,
): Promise<() => Promise<void>> {
  const listener = (received: string, message: string) => {
    if (received !== channel) return;
    const envelope = parseProjectEventEnvelope(message);
    if (envelope !== null) onEvent(envelope);
  };
  subscriber.on("message", listener);
  await subscriber.subscribe(channel);
  return async () => {
    subscriber.off("message", listener);
    await subscriber.unsubscribe(channel);
  };
}
