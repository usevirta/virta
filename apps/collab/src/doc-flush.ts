import { parseDocumentName } from "@virta/schema";
import {
  parseDocFlushRequest,
  type DocFlushKeys,
  type DocFlushReply,
  type DocFlushStatus,
} from "@virta/schema/doc-flush";
import type { ConnectionContext } from "./auth";
import type { LogEntry } from "./persistence";
import type { Extension } from "@hocuspocus/server";

/**
 * Collab side of the live document flush protocol (@virta/schema/doc-flush): the instance
 * registers the documents it holds, keeps itself alive in Redis, and answers flush requests.
 */

/** A dedicated Redis subscriber connection (ioredis); may be shared with other subscriptions. */
export interface DocFlushSubscriber {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
}

/** Commands on a regular (non-subscribed) Redis connection (satisfied by ioredis). */
export interface DocFlushRedis {
  publish(channel: string, message: string): Promise<unknown>;
  set(key: string, value: string, mode: "PX", milliseconds: number): Promise<unknown>;
  sadd(key: string, member: string): Promise<unknown>;
  srem(key: string, member: string): Promise<unknown>;
  pexpire(key: string, milliseconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type DocHoldersOptions = {
  redis: DocFlushRedis;
  keys: DocFlushKeys;
  instanceId: string;
  /** Ids of the documents this instance holds state of: loaded, or with unpersisted updates. */
  heldDocs: () => Iterable<string>;
  heartbeatMs: number;
  /** Lifetime of the instance liveness key. */
  ttlMs: number;
  /** Lifetime of a holder entry without refresh; outlives the liveness key (see doc-flush). */
  holderTtlMs: number;
  /**
   * Without a successful renewal for this long (whether the commands failed or are still
   * pending), `onLost` is called once per outage and new connections are refused until a
   * renewal succeeds again.
   */
  failClosedAfterMs: number;
  /** Must stop writes on this instance: close every connection, which flushes the buffers. */
  onLost: () => void;
  log: (entry: LogEntry) => void;
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Redis did not answer within ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Registers this instance as a holder of every document it holds state of, so the API never
 * assumes a document has no unpersisted updates while this instance may have some. Its
 * `extension` must come after persistence in the extension list: a document is released only
 * after persistence has flushed it on unload.
 *
 * Fail closed: a watchdog on the monotonic clock, independent of pending Redis commands, closes
 * every connection and refuses new ones when no renewal has succeeded for `failClosedAfterMs`,
 * well before the liveness key expires. Each renewal also has its own timeout.
 */
export class DocHolders {
  readonly extension: Extension<ConnectionContext>;
  readonly #options: DocHoldersOptions;
  #heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  #watchdogTimer: ReturnType<typeof setInterval> | undefined;
  #renewing = false;
  #lastSuccess = performance.now();
  #lost = false;

  constructor(options: DocHoldersOptions) {
    this.#options = options;
    this.extension = {
      extensionName: "virta-doc-holders",
      onConnect: () =>
        this.#lost
          ? Promise.reject(new Error("Document holders are not renewed; refusing connections"))
          : Promise.resolve(),
      // A document whose holder cannot be recorded does not load (fail closed).
      onLoadDocument: async ({ documentName }) => {
        const docId = parseDocumentName(documentName);
        if (docId !== null) await this.#register(docId);
      },
      afterUnloadDocument: async ({ instance, documentName }) => {
        const docId = parseDocumentName(documentName);
        // Loaded again meanwhile: still held.
        if (docId === null || instance.documents.has(documentName)) return;
        const { redis, keys, instanceId } = this.#options;
        try {
          await redis.del(keys.holder(docId, instanceId));
          await redis.srem(keys.holders(docId), instanceId);
        } catch (error) {
          // The entry expires on its own once no heartbeat refreshes it.
          this.#options.log({
            level: "warn",
            message: "Releasing a document holder failed",
            docId,
            error: errorMessage(error),
          });
        }
      },
    };
  }

  /** True while renewals keep failing: writes are stopped and new connections refused. */
  get lost(): boolean {
    return this.#lost;
  }

  /** First renewal (rejects when Redis is unreachable), then heartbeat and watchdog timers. */
  async start(): Promise<void> {
    await this.#renew();
    this.#lastSuccess = performance.now();
    this.#heartbeatTimer = setInterval(() => void this.#heartbeat(), this.#options.heartbeatMs);
    this.#watchdogTimer = setInterval(
      () => this.#watchdog(),
      Math.max(10, this.#options.failClosedAfterMs / 5),
    );
  }

  /** Stops the timers and removes the liveness key; call after the documents are flushed. */
  async stop(): Promise<void> {
    clearInterval(this.#heartbeatTimer);
    clearInterval(this.#watchdogTimer);
    this.#heartbeatTimer = undefined;
    this.#watchdogTimer = undefined;
    await this.#options.redis.del(this.#options.keys.instance(this.#options.instanceId));
  }

  async #register(docId: string): Promise<void> {
    const { redis, keys, instanceId, holderTtlMs } = this.#options;
    await redis.set(keys.holder(docId, instanceId), "1", "PX", holderTtlMs);
    await redis.sadd(keys.holders(docId), instanceId);
    await redis.pexpire(keys.holders(docId), holderTtlMs);
  }

  #renew(): Promise<unknown> {
    const { redis, keys, instanceId, ttlMs, heldDocs, heartbeatMs } = this.#options;
    return withTimeout(
      Promise.all([
        redis.set(keys.instance(instanceId), "1", "PX", ttlMs),
        ...[...heldDocs()].map((docId) => this.#register(docId)),
      ]),
      heartbeatMs,
    );
  }

  async #heartbeat(): Promise<void> {
    if (this.#renewing) return;
    this.#renewing = true;
    try {
      await this.#renew();
      this.#lastSuccess = performance.now();
      if (this.#lost)
        this.#options.log({ level: "warn", message: "Document holders renewed again" });
      this.#lost = false;
    } catch (error) {
      this.#options.log({
        level: "warn",
        message: "Renewing document holders failed",
        error: errorMessage(error),
      });
    } finally {
      this.#renewing = false;
    }
  }

  #watchdog(): void {
    const sinceSuccess = performance.now() - this.#lastSuccess;
    if (this.#lost || sinceSuccess < this.#options.failClosedAfterMs) return;
    this.#lost = true;
    this.#options.log({
      level: "error",
      message: "Document holders could not be renewed; closing every connection",
      sinceSuccessMs: Math.round(sinceSuccess),
    });
    this.#options.onLost();
  }
}

export type DocFlushResponderOptions = {
  subscriber: DocFlushSubscriber;
  publisher: Pick<DocFlushRedis, "publish">;
  keys: DocFlushKeys;
  instanceId: string;
  /** Persists the buffered updates of a document; false when it is not loaded here. */
  flush: (docId: string) => Promise<boolean>;
  log: (entry: LogEntry) => void;
};

/**
 * Answers flush requests: every request gets one reply carrying this instance's id. A write that
 * keeps failing (database outage) is retried by the persistence layer and answered once it
 * succeeds; the requester stops waiting at its deadline. Returns the unsubscribe.
 */
export async function startDocFlushResponder(
  options: DocFlushResponderOptions,
): Promise<() => Promise<void>> {
  const { subscriber, publisher, keys, instanceId, flush, log } = options;

  const answer = async (requestId: string, docId: string) => {
    let status: DocFlushStatus;
    try {
      status = (await flush(docId)) ? "flushed" : "not_loaded";
    } catch (error) {
      status = "failed";
      log({
        level: "error",
        message: "Flushing a document on request failed",
        docId,
        error: errorMessage(error),
      });
    }
    const reply: DocFlushReply = { requestId, instanceId, status };
    try {
      await publisher.publish(keys.replies, JSON.stringify(reply));
    } catch (error) {
      log({
        level: "warn",
        message: "Publishing a flush reply failed",
        docId,
        error: errorMessage(error),
      });
    }
  };

  const listener = (channel: string, message: string) => {
    if (channel !== keys.requests) return;
    const request = parseDocFlushRequest(message);
    if (request !== null) void answer(request.requestId, request.docId);
  };
  subscriber.on("message", listener);
  await subscriber.subscribe(keys.requests);
  return async () => {
    subscriber.off("message", listener);
    await subscriber.unsubscribe(keys.requests);
  };
}
