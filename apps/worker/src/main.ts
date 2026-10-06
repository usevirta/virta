import { createDb } from "@virta/schema/db";
import { Redis } from "ioredis";
import { ConfigError, loadConfig } from "./config";
import { createCompactionStore } from "./jobs/compact-doc";
import { createCompactDocWorker, stopWorker, writeLog } from "./queues";
import { createServer } from "./server";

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
  // BullMQ workers block on their connection and require unlimited retries per request.
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });
  redis.on("error", (error: Error) => {
    writeLog({ level: "warn", message: "Redis error", error: error.message });
  });

  const worker = createCompactDocWorker({
    connection: redis,
    store: createCompactionStore(db),
    concurrency: config.WORKER_CONCURRENCY,
  });
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.WORKER_PORT, "0.0.0.0", resolve);
  });
  writeLog({ level: "info", message: "Worker started", port: config.WORKER_PORT });

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void (async () => {
      const drained = await stopWorker(worker, config.WORKER_SHUTDOWN_TIMEOUT_MS);
      if (!drained) writeLog({ level: "error", message: "Shutdown timed out with active jobs" });
      server.closeAllConnections();
      await Promise.allSettled([
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
        redis.quit(),
        db.$client.end(),
      ]);
      return drained ? 0 : 1;
    })().then((code) => process.exit(code), fail);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

bootstrap().catch(fail);
