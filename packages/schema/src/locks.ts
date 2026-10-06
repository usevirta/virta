import { z } from "zod";

/**
 * Lock registry contract shared by every service and the browser. Only types, schemas and
 * key/channel naming live here; the Redis-backed registry is in `@virta/schema/lock-registry`.
 */

/** Default lock lifetime without a heartbeat (10 · Multiplayer: 60 s). */
export const DEFAULT_LOCK_TTL_SECONDS = 60;

/** Redis pub/sub channel carrying every lock change event. */
export const LOCK_EVENTS_CHANNEL = "lock-events";

/** A lockable object is the `docs.id` of a page or component source document. */
export const LockObjectId = z.uuid();
export const LockProjectId = z.uuid();

export const LockActorKind = z.enum(["user", "agent"]);
export type LockActorKind = z.infer<typeof LockActorKind>;

/** Who holds a lock; this is what other clients and the collab server see. */
export const LockHolder = z.object({
  actorId: z.string().min(1),
  actorKind: LockActorKind,
  actorName: z.string().min(1),
  /** ISO timestamp of the acquisition. */
  since: z.iso.datetime(),
});
export type LockHolder = z.infer<typeof LockHolder>;

export const LOCK_EVENT_TYPES = ["acquired", "released", "force_released", "expired"] as const;
export type LockEventType = (typeof LOCK_EVENT_TYPES)[number];

/**
 * Published on `LOCK_EVENTS_CHANNEL` whenever the holder of an object changes. Renewals do not
 * emit. `holder` is the actor that gained the lock (`acquired`) or lost it (other types; null for
 * `expired`, because the value is already gone when the TTL fires).
 */
export const LockEvent = z.object({
  type: z.enum(LOCK_EVENT_TYPES),
  projectId: LockProjectId,
  objectId: LockObjectId,
  holder: LockHolder.nullable(),
  /** Actor that forced the release (`force_released` only). */
  by: z.string().min(1).nullable(),
  /** Epoch milliseconds as seen by Redis. */
  at: z.number().int(),
});
export type LockEvent = z.infer<typeof LockEvent>;

/** What the holder keeps to renew and release: the per-acquire secret token. */
export const LockGrant = LockHolder.extend({ token: z.string().min(1) });
export type LockGrant = z.infer<typeof LockGrant>;

export const lockKey = (projectId: string, objectId: string): string =>
  `lock:${projectId}:${objectId}`;

/** Redis set of the object ids that currently have a lock key in a project. */
export const lockProjectIndexKey = (projectId: string): string => `locks:project:${projectId}`;

/**
 * Stateless collab message the server sends on a source subdocument whenever the connection's
 * write access changes at runtime (lock gained or lost). The initial access is the provider's
 * `authorizedScope`; after a switch to read-only the server rejects (never applies) further
 * updates from that connection, so the client must stop editing, branch or drop its unsynced
 * local changes and reopen the subdocument from the server state before writing again (later
 * updates would depend on the rejected ones).
 */
export const CollabAccessMessage = z.object({
  type: z.literal("access"),
  readOnly: z.boolean(),
});
export type CollabAccessMessage = z.infer<typeof CollabAccessMessage>;
