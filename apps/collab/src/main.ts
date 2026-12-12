import { randomUUID } from "node:crypto";
import { parseDocumentName } from "@virta/schema";
import { frameThumbnails, createDb } from "@virta/schema/db";
import {
  DOC_FLUSH_FAIL_CLOSED_AFTER_MS,
  DOC_FLUSH_HEARTBEAT_MS,
  DOC_FLUSH_HOLDER_TTL_MS,
  DOC_FLUSH_INSTANCE_TTL_MS,
  docFlushKeys,
} from "@virta/schema/doc-flush";
import { DocFlushClient } from "@virta/schema/doc-flush/client";
import { LockRegistry, startLockSweeper } from "@virta/schema/lock-registry";
import { QUEUE_NAMES, frameThumbnailPayload, thumbnailJobOptions } from "@virta/schema/queues";
import { Queue } from "bullmq";
import { and, eq, or, inArray, arrayContains } from "drizzle-orm";
import { Redis } from "ioredis";
import { AccessRevalidation } from "./access-revalidation";
import { authDepsFrom, createAccessCheck } from "./auth";
import { ConfigError, loadConfig } from "./config";
import { DocHolders, startDocFlushResponder } from "./doc-flush";
import { libraryCopySync } from "./library-copy-sync";
import { LockEnforcement } from "./lock-enforcement";
import {
  createCompactionQueue,
  createCompactionScheduler,
  createPersistence,
  writeLog,
} from "./persistence";
import { ProjectEventRelay } from "./project-events";
import { createCollabServer } from "./server";
import { shutdown } from "./shutdown";
import { ThumbnailChanges } from "./thumbnail-changes";
import { AutomaticVersions } from "./versions/auto";
import { ProjectVersions } from "./versions/capture";
import { startRestoreResponder } from "./versions/restore";
import type * as Y from "yjs";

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

  const thumbnails = new Queue(QUEUE_NAMES.frameThumbnail, { connection: redis });
  thumbnails.on("error", (error) =>
    writeLog({ level: "warn", message: "Thumbnail queue error", error: error.message }),
  );
  const changes = new ThumbnailChanges();
  async function scheduleThumbnails(docId: string, document: Y.Doc, caughtUp: boolean) {
    const ids = changes.flush(document, caughtUp);
    if (ids?.length === 0) return;
    const rows = await db
      .select({ rootDocId: frameThumbnails.rootDocId, frameId: frameThumbnails.frameId })
      .from(frameThumbnails)
      .where(
        ids
          ? and(eq(frameThumbnails.rootDocId, docId), inArray(frameThumbnails.frameId, ids))
          : or(
              eq(frameThumbnails.sourceDocId, docId),
              arrayContains(frameThumbnails.componentDocIds, [docId]),
            ),
      );
    if (rows.length)
      await thumbnails.addBulk(
        rows.map((row) => {
          const data = frameThumbnailPayload.parse(row);
          return { name: QUEUE_NAMES.frameThumbnail, data, opts: thumbnailJobOptions(data) };
        }),
      );
  }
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
    onLoaded: (document) => changes.load(document),
    onPersisted: (docId, count, document, caughtUp) => {
      void scheduleThumbnails(docId, document, caughtUp).catch((error: unknown) =>
        writeLog({
          level: "warn",
          message: "Thumbnail invalidation failed",
          docId,
          error: String(error),
        }),
      );
      compaction.recordPersisted(docId, count);
    },
    flushIntervalMs: config.COLLAB_PERSIST_FLUSH_INTERVAL_MS,
    flushMaxUpdates: config.COLLAB_PERSIST_FLUSH_MAX_UPDATES,
    backlogWarnThreshold: config.COLLAB_PERSIST_BACKLOG_WARN_THRESHOLD,
    docLimit: {
      updates: config.COLLAB_PERSIST_DOC_MAX_UPDATES,
      bytes: config.COLLAB_PERSIST_DOC_MAX_BYTES,
    },
    maxBufferedBytes: config.COLLAB_PERSIST_MAX_BYTES,
  });
  // Lock and access events and flush requests need a dedicated connection: a subscribed ioredis
  // client accepts no other commands. The subscriptions share it.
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
  // Project events (alias changes, ...) for the editors on each project's root document.
  const projectEvents = new ProjectEventRelay(subscriber);
  await projectEvents.start();

  // Live document flushes for the API (@virta/schema/doc-flush). Holders come after persistence
  // so a document is released only once it has been flushed on unload.
  const instanceId = randomUUID();
  const flushKeys = docFlushKeys(config.REDIS_KEY_PREFIX);
  const holders = new DocHolders({
    redis,
    keys: flushKeys,
    instanceId,
    // Loaded documents, and unloaded ones whose buffer is still draining.
    heldDocs: () => {
      const held = new Set(Object.keys(persistence.pendingByDoc()));
      for (const name of server.hocuspocus.documents.keys()) {
        const docId = parseDocumentName(name);
        if (docId !== null) held.add(docId);
      }
      return held;
    },
    heartbeatMs: DOC_FLUSH_HEARTBEAT_MS,
    ttlMs: DOC_FLUSH_INSTANCE_TTL_MS,
    holderTtlMs: DOC_FLUSH_HOLDER_TTL_MS,
    failClosedAfterMs: DOC_FLUSH_FAIL_CLOSED_AFTER_MS,
    onLost: () => {
      server.hocuspocus.closeConnections();
    },
    log: writeLog,
  });
  const flush = new DocFlushClient(
    redis,
    config.REDIS_KEY_PREFIX,
    config.COLLAB_FLUSH_TIMEOUT_MS,
    (message) => writeLog({ level: "warn", message }),
  );
  const versions = new ProjectVersions(db, (docId) => flush.flush(docId));
  const automatic = new AutomaticVersions({
    redis,
    prefix: config.REDIS_KEY_PREFIX,
    intervalMs: config.COLLAB_VERSION_INTERVAL_MS,
    idleGapMs: config.COLLAB_VERSION_IDLE_GAP_MS,
    capture: (projectId) => versions.captureProjectVersion(projectId, "auto"),
    onError: (error) =>
      writeLog({ level: "error", message: "Automatic version failed", error: String(error) }),
  });
  const copySync = await libraryCopySync(db);
  const server = createCollabServer({
    config,
    db,
    redis,
    extensions: [
      copySync.extension,
      persistence,
      holders.extension,
      projectEvents.extension,
      automatic.extension,
    ],
    locks,
    access,
    refuseOnArrival: (data) => persistence.refusal(data),
  });
  await holders.start();
  const stopDocFlush = await startDocFlushResponder({
    subscriber,
    publisher: redis,
    keys: flushKeys,
    instanceId,
    flush: (docId) => persistence.flushDoc(docId),
    log: writeLog,
  });
  const stopRestore = await startRestoreResponder(
    redis,
    subscriber,
    config.REDIS_KEY_PREFIX,
    instanceId,
    {
      db,
      versions,
      server: server.hocuspocus,
      locks: registry,
    },
  );
  await server.listen(config.COLLAB_PORT);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    shutdown({
      stop: async () => {
        await stopRestore();
        await server.close();
        await automatic.stop();
        await flush.close();
        copySync.stop();
        await holders.stop().catch(() => undefined);
        compaction.dispose();
        stopSweeper();
        await Promise.allSettled([
          compactionQueue.close(),
          thumbnails.close(),
          Promise.allSettled([
            locks.stop(),
            access.stop(),
            projectEvents.stop(),
            stopDocFlush(),
          ]).finally(() => subscriber.quit()),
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
