import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import {
  docFlushKeys,
  parseDocFlushReply,
  type DocFlushKeys,
  type DocFlushReply,
  type DocFlushRequest,
} from "@virta/schema/doc-flush";
import { CONFIG, type Config } from "../config/config";
import { REDIS } from "../redis/redis.module";
import type { Redis } from "ioredis";

/** The collab servers could not confirm that a document's buffered updates are persisted. */
export class DocFlushError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocFlushError";
  }
}

type Waiter = {
  /** Live holders that must answer, by instance id. */
  pending: Set<string>;
  resolve: () => void;
  reject: (error: Error) => void;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Asks the collab instances holding a document to persist its buffered updates
 * (@virta/schema/doc-flush), so state read from Postgres afterwards includes every edit they
 * applied. Replies arrive on a dedicated subscriber connection, opened on first use.
 */
@Injectable()
export class DocFlushService implements OnApplicationShutdown {
  private readonly logger = new Logger(DocFlushService.name);
  private readonly keys: DocFlushKeys;
  private readonly waiters = new Map<string, Waiter>();
  private subscriber: Redis | undefined;
  private subscribing: Promise<void> | undefined;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
  ) {
    this.keys = docFlushKeys(config.REDIS_KEY_PREFIX);
  }

  /**
   * Resolves once every collab instance holding the document has confirmed that its buffered
   * updates are persisted; at once when none holds it. Rejects with `DocFlushError` when Redis
   * fails, a holder is no longer alive (its buffer may still be draining) or reports a failure,
   * or the whole exchange (subscribing, reading the holders, publishing, replies) does not
   * complete within COLLAB_FLUSH_TIMEOUT_MS.
   */
  async flush(docId: string): Promise<void> {
    const timeoutMs = this.config.COLLAB_FLUSH_TIMEOUT_MS;
    const requestId = randomUUID();
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new DocFlushError(`The collab servers did not confirm within ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      await Promise.race([this.exchange(requestId, docId, () => settled), deadline]);
    } catch (error) {
      if (error instanceof DocFlushError) throw error;
      throw new DocFlushError(`Redis failed: ${messageOf(error)}`);
    } finally {
      settled = true;
      clearTimeout(timer);
      this.waiters.delete(requestId);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const subscriber = this.subscriber;
    this.subscriber = undefined;
    if (!subscriber) return;
    try {
      await subscriber.quit();
    } catch {
      subscriber.disconnect();
    }
  }

  private async exchange(requestId: string, docId: string, settled: () => boolean): Promise<void> {
    await this.subscribe();
    const holders = await this.holders(docId);
    // Past the deadline the caller has already cleaned up: register nothing.
    if (holders.size === 0 || settled()) return;
    const replies = new Promise<void>((resolve, reject) => {
      this.waiters.set(requestId, { pending: holders, resolve, reject });
    });
    const request: DocFlushRequest = { requestId, docId };
    await this.redis.publish(this.keys.requests, JSON.stringify(request));
    await replies;
  }

  /**
   * Instance ids with a holder entry for the document, all of them alive. An index member whose
   * entry expired is stale and removed; an entry whose instance is no longer alive fails the
   * request, since that instance's buffer may still be draining.
   */
  private async holders(docId: string): Promise<Set<string>> {
    const indexKey = this.keys.holders(docId);
    const registered = await this.redis.smembers(indexKey);
    if (registered.length === 0) return new Set();
    const entries = await this.redis.mget(...registered.map((id) => this.keys.holder(docId, id)));
    const alive = await this.redis.mget(...registered.map((id) => this.keys.instance(id)));
    const holders = new Set<string>();
    const stale: string[] = [];
    let gone: string | undefined;
    registered.forEach((id, index) => {
      if (entries[index] === null) stale.push(id);
      else if (alive[index] === null) gone ??= id;
      else holders.add(id);
    });
    if (stale.length > 0) {
      await this.redis.srem(indexKey, ...stale).catch((error: unknown) => {
        this.logger.warn(`Removing stale document holders failed: ${messageOf(error)}`);
      });
    }
    if (gone !== undefined) {
      throw new DocFlushError(`Collab instance ${gone} holds the document but is no longer alive`);
    }
    return holders;
  }

  private subscribe(): Promise<void> {
    this.subscribing ??= (async () => {
      const subscriber = this.redis.duplicate();
      subscriber.on("error", (error: Error) => {
        this.logger.warn(`Flush reply subscriber: ${error.message}`);
      });
      subscriber.on("message", (channel: string, message: string) => {
        if (channel !== this.keys.replies) return;
        const reply = parseDocFlushReply(message);
        if (reply) this.onReply(reply);
      });
      try {
        await subscriber.subscribe(this.keys.replies);
      } catch (error) {
        subscriber.disconnect();
        throw error;
      }
      this.subscriber = subscriber;
    })().catch((error: unknown) => {
      this.subscribing = undefined;
      throw error;
    });
    return this.subscribing;
  }

  /** Counts each holder once: a reply delivered twice (or from a non-holder) changes nothing. */
  private onReply(reply: DocFlushReply): void {
    const waiter = this.waiters.get(reply.requestId);
    if (!waiter?.pending.has(reply.instanceId)) return;
    if (reply.status === "failed") {
      waiter.reject(new DocFlushError(`Collab instance ${reply.instanceId} failed to persist`));
      return;
    }
    waiter.pending.delete(reply.instanceId);
    if (waiter.pending.size === 0) waiter.resolve();
  }
}
