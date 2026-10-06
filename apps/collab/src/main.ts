import { createDb } from "@virta/schema/db";
import { Redis } from "ioredis";
import { ConfigError, loadConfig } from "./config";
import { createCollabServer } from "./server";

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

  const server = createCollabServer({ config, db, redis });
  await server.listen(config.COLLAB_PORT);

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    server
      .close()
      .then(() => Promise.allSettled([redis.quit(), db.$client.end()]))
      .then(() => process.exit(0), fail);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

bootstrap().catch(fail);
