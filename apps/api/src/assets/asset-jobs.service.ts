import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { assetJobOutbox, type Db } from "@virta/schema/db";
import {
  ASSET_JOB_OPTIONS,
  QUEUE_NAMES,
  assetJobId,
  type AssetJobPayload,
} from "@virta/schema/queues";
import { Queue } from "bullmq";
import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import { Redis } from "ioredis";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { SVG_MIME, isRasterImage } from "./mime";

export type AssetQueueName = typeof QUEUE_NAMES.assetVariants | typeof QUEUE_NAMES.assetSanitizeSvg;

const ASSET_QUEUES: readonly string[] = [QUEUE_NAMES.assetVariants, QUEUE_NAMES.assetSanitizeSvg];

/** Post-processing jobs an asset of (detected) type `mime` needs, by queue. */
export function assetJobQueues(mime: string): AssetQueueName[] {
  if (mime === SVG_MIME) return [QUEUE_NAMES.assetSanitizeSvg];
  if (isRasterImage(mime)) return [QUEUE_NAMES.assetVariants];
  return [];
}

type Executor = Pick<Db, "insert">;
type OutboxEntry = { assetId: string; queue: string };

/** Outbox entries older than this are dispatched by the sweep (younger ones by their request). */
const SWEEP_GRACE_MS = 30_000;
const SWEEP_BATCH = 100;

/**
 * Producer of the asset post-processing queues consumed by the worker, through an outbox: jobs are
 * recorded in the transaction that creates the asset, then dispatched with a deterministic job id
 * (adding one already queued is a no-op). Entries a crash left undispatched are picked up by a
 * periodic sweep.
 *
 * Delivery is at least once: a crash between the queue accepting a job and the outbox update, or a
 * finished job freeing its id before a sweep, sends it again. Consumers must be idempotent.
 */
@Injectable()
export class AssetJobsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AssetJobsService.name);
  private readonly queues = new Map<string, Queue<AssetJobPayload>>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  onApplicationBootstrap(): void {
    const interval = this.config.ASSET_OUTBOX_SWEEP_INTERVAL_MS;
    if (!(interval > 0)) return;
    this.timer = setInterval(() => {
      this.sweep().catch((error: unknown) => {
        this.logger.warn(`Asset job sweep failed: ${String(error)}`);
      });
    }, interval);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer);
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
  }

  /** Records the jobs an asset needs; call inside the transaction that inserts the asset. */
  async record(executor: Executor, assetId: string, mime: string): Promise<void> {
    const queues = assetJobQueues(mime);
    if (queues.length === 0) return;
    await executor
      .insert(assetJobOutbox)
      .values(queues.map((queue) => ({ assetId, queue })))
      .onConflictDoNothing();
  }

  /** Dispatches the undispatched jobs of one asset, after its transaction committed. */
  async dispatch(assetId: string): Promise<void> {
    const entries = await this.db
      .select({ assetId: assetJobOutbox.assetId, queue: assetJobOutbox.queue })
      .from(assetJobOutbox)
      .where(and(eq(assetJobOutbox.assetId, assetId), isNull(assetJobOutbox.dispatchedAt)));
    for (const entry of entries) await this.send(entry);
  }

  /**
   * Dispatches entries left undispatched (crash or queue outage), each on its own; returns how
   * many it sent.
   */
  async sweep(graceMs = SWEEP_GRACE_MS): Promise<number> {
    const entries = await this.db
      .select({ assetId: assetJobOutbox.assetId, queue: assetJobOutbox.queue })
      .from(assetJobOutbox)
      .where(
        and(
          isNull(assetJobOutbox.dispatchedAt),
          lt(assetJobOutbox.createdAt, sql`now() - make_interval(secs => ${graceMs / 1000})`),
        ),
      )
      .orderBy(asc(assetJobOutbox.createdAt))
      .limit(SWEEP_BATCH);
    let sent = 0;
    for (const entry of entries) {
      // One failing entry must not hold back the others; it stays pending for the next sweep.
      try {
        await this.send(entry);
        sent++;
      } catch (error) {
        this.logger.warn(
          `Dispatching ${entry.queue} job of asset ${entry.assetId} failed: ${String(error)}`,
        );
      }
    }
    return sent;
  }

  private async send(entry: OutboxEntry): Promise<void> {
    if (!ASSET_QUEUES.includes(entry.queue)) {
      throw new Error(`Unknown asset queue ${entry.queue}`);
    }
    const queue = entry.queue as AssetQueueName;
    const jobId = assetJobId(queue, entry.assetId);
    // A re-armed entry (the asset changed since) must run again: a finished job of the same id
    // would make the add a no-op. A waiting or active one will read the current row anyway.
    const previous = await this.queue(queue).getJob(jobId);
    const state = previous ? await previous.getState() : undefined;
    if (previous && (state === "completed" || state === "failed")) await previous.remove();
    await this.queue(queue).add(queue, { assetId: entry.assetId }, { ...ASSET_JOB_OPTIONS, jobId });
    await this.db
      .update(assetJobOutbox)
      .set({ dispatchedAt: new Date() })
      .where(and(eq(assetJobOutbox.assetId, entry.assetId), eq(assetJobOutbox.queue, queue)));
  }

  /** Queues are created on first use and share the API's Redis connection. */
  private queue(name: AssetQueueName): Queue<AssetJobPayload> {
    let queue = this.queues.get(name);
    if (!queue) {
      queue = new Queue<AssetJobPayload>(name, { connection: this.redis });
      // Failed adds reject the caller; connection errors are already logged by the Redis module.
      queue.on("error", () => undefined);
      this.queues.set(name, queue);
    }
    return queue;
  }
}
