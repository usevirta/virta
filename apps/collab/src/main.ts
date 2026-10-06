import { createDb } from "@virta/schema/db";
import { Redis } from "ioredis";
import { ConfigError, loadConfig } from "./config";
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
  const server = createCollabServer({ config, db, redis, extensions: [persistence] });
  await server.listen(config.COLLAB_PORT);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    shutdown({
      stop: async () => {
        await server.close();
        compaction.dispose();
        await Promise.allSettled([compactionQueue.close(), redis.quit(), db.$client.end()]);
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
