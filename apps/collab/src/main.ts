import { createDb } from "@virta/schema/db";
import { LockRegistry, startLockSweeper } from "@virta/schema/lock-registry";
import { Redis } from "ioredis";
import { AccessRevalidation } from "./access-revalidation";
import { authDepsFrom, createAccessCheck } from "./auth";
import { ConfigError, loadConfig } from "./config";
import { LockEnforcement } from "./lock-enforcement";
import {
  createCompactionQueue,
  createCompactionScheduler,
  createPersistence,
  writeLog,
} from "./persistence";
import { createCollabServer } from "./server";
import { shutdown } from "./shutdown";

function fail(error: unknown): never {
  const message =
    error instanceof ConfigError
      ? error.message
      : error instanceof Error
        ? (error.stack ?? error.message)
        : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function bootstrap() {
  const config = loadConfig();
  const db = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  redis.on("error", (error: Error) => {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", time: new Date().toISOString(), message: "Redis error", error: error.message })}\n`,
    );
  });

  const compactionQueue = createCompactionQueue(redis);
  const compaction = createCompactionScheduler({
    enqueue: (docId) => compactionQueue.enqueue(docId),
    everyUpdates: config.COLLAB_COMPACT_EVERY_UPDATES,
    activityMs: config.COLLAB_COMPACT_ACTIVITY_MS,
    onError: (error, docId) => {
      writeLog({
        level: "warn",
        message: "Enqueuing compaction failed",
        docId,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });

  const persistence = createPersistence({
    db,
    onPersisted: (docId, count) => {
      compaction.recordPersisted(docId, count);
    },
    flushIntervalMs: config.COLLAB_PERSIST_FLUSH_INTERVAL_MS,
    flushMaxUpdates: config.COLLAB_PERSIST_FLUSH_MAX_UPDATES,
    backlogWarnThreshold: config.COLLAB_PERSIST_BACKLOG_WARN_THRESHOLD,
  });
  // Lock and access events need a dedicated connection: a subscribed ioredis client accepts no
  // other commands. Both subscriptions share it.
  const subscriber = redis.duplicate();
  subscriber.on("error", (error: Error) => {
    writeLog({ level: "warn", message: "Redis subscriber error", error: error.message });
  });
  const registry = new LockRegistry(redis);
  const locks = new LockEnforcement({ registry, subscriber });
  await locks.start();
  const stopSweeper = startLockSweeper(registry, config.LOCK_SWEEP_INTERVAL_MS, (error) => {
    writeLog({
      level: "warn",
      message: "Sweeping expired locks failed",
      error: error instanceof Error ? error.message : String(error),
    });
  });

  const access = new AccessRevalidation({
    check: createAccessCheck(authDepsFrom(config, db, redis)),
    subscriber,
    locks,
    intervalMs: config.COLLAB_ACCESS_RECHECK_INTERVAL_MS,
    deadlineMs: config.COLLAB_ACCESS_DEADLINE_MS,
    maxFailures: config.COLLAB_ACCESS_RECHECK_MAX_FAILURES,
  });
  await access.start();

  const server = createCollabServer({
    config,
    db,
    redis,
    extensions: [persistence],
    locks,
    access,
  });
  await server.listen(config.COLLAB_PORT);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    shutdown({
      stop: async () => {
        await server.close();
        compaction.dispose();
        stopSweeper();
        await Promise.allSettled([
          compactionQueue.close(),
          Promise.allSettled([locks.stop(), access.stop()]).finally(() => subscriber.quit()),
          redis.quit(),
          db.$client.end(),
        ]);
      },
      timeoutMs: config.COLLAB_SHUTDOWN_TIMEOUT_MS,
      pendingByDoc: () => persistence.pendingByDoc(),
      log: writeLog,
    }).then((code) => process.exit(code), fail);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

bootstrap().catch(fail);
