import { createDb } from "@virta/schema/db";
import { AssetCache } from "./cache";
import { ConfigError, loadConfig } from "./config";
import { writeLog } from "./http";
import { RuntimeBundle, SNAPSHOT_ENGINE_RETAINED_VERSIONS } from "./routes/runtime";
import { createRenderOrigin } from "./server";
import { createAssetVerifier, keyringFromConfig } from "./signing";
import { createDbAssetLookup, createS3Client, createS3ObjectStore } from "./storage";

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
  const s3 = createS3Client(config);
  const { server } = createRenderOrigin({
    frameAncestors: config.RENDER_FRAME_ANCESTORS,
    verify: createAssetVerifier({
      keyring: keyringFromConfig(config),
      maxTtlSeconds: config.RENDER_SIGNING_MAX_TTL_SECONDS,
    }),
    lookup: createDbAssetLookup(db),
    store: createS3ObjectStore(s3, config.S3_BUCKET),
    cache: new AssetCache(config.RENDER_CACHE_MAX_BYTES, config.RENDER_CACHE_MAX_ENTRY_BYTES),
    runtime: new RuntimeBundle(config.RUNTIME_BUNDLE_PATH),
    snapshotEngine: new RuntimeBundle(
      config.SNAPSHOT_ENGINE_PATH,
      "Snapshot engine",
      SNAPSHOT_ENGINE_RETAINED_VERSIONS,
    ),
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.RENDER_ORIGIN_PORT, "0.0.0.0", resolve);
  });
  writeLog({ level: "info", message: "Render origin started", port: config.RENDER_ORIGIN_PORT });

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.closeAllConnections();
    void Promise.allSettled([
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
      db.$client.end(),
    ]).then(() => {
      s3.destroy();
      process.exit(0);
    }, fail);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

bootstrap().catch(fail);
