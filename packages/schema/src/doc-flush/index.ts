import { z } from "zod";

/**
 * Live document flush requests from the API to the collab servers, over Redis (the internal
 * channel the API already uses for access events; only services holding the Redis credentials
 * can use it). The collab server buffers document updates for up to
 * COLLAB_PERSIST_FLUSH_INTERVAL_MS before writing them; an API operation that copies persisted
 * state (page duplicate) first makes every collab instance holding the document write them.
 *
 * Ownership: each collab instance has a random instance id and keeps
 * - `instance(id)`, a liveness key with a TTL of DOC_FLUSH_INSTANCE_TTL_MS, refreshed every
 *   DOC_FLUSH_HEARTBEAT_MS;
 * - for every document it holds state of (loaded, or with unpersisted updates), a holder entry
 *   `holder(docId, id)` with the longer TTL DOC_FLUSH_HOLDER_TTL_MS, and its id in the index set
 *   `holders(docId)`. The entry is written before the document accepts edits, refreshed by the
 *   heartbeat, and deleted by the instance only once the document is unloaded and flushed.
 * An instance that cannot renew for DOC_FLUSH_FAIL_CLOSED_AFTER_MS closes every connection and
 * refuses new ones (no more writes; the last disconnect flushes the buffer).
 *
 * Protocol: the requester reads the holder entries of the document. An entry whose instance is
 * alive is asked to flush; an entry whose instance is no longer alive fails the request: its
 * buffer may still be draining (a database write retrying), so the persisted state is not
 * proven current. Trade-off: after a crash, duplicates of the documents it held fail (retryable)
 * until their entries expire, up to DOC_FLUSH_HOLDER_TTL_MS. No entry means the persisted state
 * is current. Replies are counted by instance id (a reply delivered twice counts once); a live
 * holder that does not answer (e.g. its subscription dropped) or answers `failed` makes the
 * request fail: never assume.
 *
 * Channels and keys carry a deployment prefix (REDIS_KEY_PREFIX): pub/sub channels are shared by
 * every logical database of a Redis server. Server-only module.
 */

/** Lifetime of an instance's liveness key without a heartbeat. */
export const DOC_FLUSH_INSTANCE_TTL_MS = 15_000;
/** How often a collab instance refreshes its liveness key and the holder sets of its documents. */
export const DOC_FLUSH_HEARTBEAT_MS = 5_000;
/** An instance unable to renew for this long closes its connections (before its key expires). */
export const DOC_FLUSH_FAIL_CLOSED_AFTER_MS = DOC_FLUSH_INSTANCE_TTL_MS / 2;
/**
 * Lifetime of a holder entry without refresh: the liveness TTL plus the time a buffered batch
 * may keep retrying its database write (two retries at the 30 s maximum backoff).
 */
export const DOC_FLUSH_HOLDER_TTL_MS = DOC_FLUSH_INSTANCE_TTL_MS + 60_000;

/** Default REDIS_KEY_PREFIX. */
export const DEFAULT_REDIS_KEY_PREFIX = "virta:";

export type DocFlushKeys = {
  requests: string;
  replies: string;
  /** Index set of the instance ids with a holder entry for a document. */
  holders: (docId: string) => string;
  /** Holder entry of one instance for one document. */
  holder: (docId: string, instanceId: string) => string;
  /** Liveness key of a collab instance. */
  instance: (instanceId: string) => string;
};

export function docFlushKeys(prefix: string): DocFlushKeys {
  return {
    requests: `${prefix}doc-flush:requests`,
    replies: `${prefix}doc-flush:replies`,
    holders: (docId) => `${prefix}doc-flush:holders:${docId}`,
    holder: (docId, instanceId) => `${prefix}doc-flush:holder:${docId}:${instanceId}`,
    instance: (instanceId) => `${prefix}doc-flush:instance:${instanceId}`,
  };
}

export const DocFlushRequest = z.object({ requestId: z.uuid(), docId: z.uuid() });
export type DocFlushRequest = z.infer<typeof DocFlushRequest>;

/**
 * `flushed`: the document was loaded and its buffered updates are now persisted.
 * `not_loaded`: this instance holds no state of the document.
 * `failed`: the updates could not be written; they stay buffered.
 */
export const DocFlushStatus = z.enum(["flushed", "not_loaded", "failed"]);
export type DocFlushStatus = z.infer<typeof DocFlushStatus>;

export const DocFlushReply = z.object({
  requestId: z.uuid(),
  instanceId: z.uuid(),
  status: DocFlushStatus,
});
export type DocFlushReply = z.infer<typeof DocFlushReply>;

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

/** Parses one raw request; anything malformed is ignored (null). */
export function parseDocFlushRequest(message: string): DocFlushRequest | null {
  return parseJson(DocFlushRequest, message);
}

/** Parses one raw reply; anything malformed is ignored (null). */
export function parseDocFlushReply(message: string): DocFlushReply | null {
  return parseJson(DocFlushReply, message);
}
