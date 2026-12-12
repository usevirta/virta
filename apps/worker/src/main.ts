import { createDb } from "@virta/schema/db";
import { PublishedLibraries } from "@virta/schema/library-content";
import { sendMail } from "@virta/schema/mail";
import {
  exportJobPayload,
  frameThumbnailPayload,
  QUEUE_NAMES,
  renderJob,
  renderKey,
  renderResult,
} from "@virta/schema/queues";
import { DEVELOPMENT_SIGNING_SECRET, signingKeyIssues } from "@virta/schema/signing";
import { ObjectStorage } from "@virta/schema/storage";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import sharp from "sharp";
import { ConfigError, loadConfig } from "./config";
import { runCommentDigest, startCommentDigest } from "./jobs/comment-digest";
import { createCompactionStore } from "./jobs/compact-doc";
import { runExportJob } from "./jobs/export";
import { frameThumbnail } from "./jobs/frame-thumbnail";
import { buildGitImport } from "./jobs/git-import-build";
import {
  effectiveImageLimits,
  generateImageVariants,
  imageJobConcurrency,
} from "./jobs/image-variants";
import { renderProject } from "./jobs/render-png";
import { sanitizeSvgAsset } from "./jobs/sanitize-svg";
import { startExportSweep } from "./jobs/sweep-exports";
import { startThumbnailSweep } from "./jobs/sweep-thumbnails";
import { startVersionThinning } from "./jobs/thin-versions";
import { createAssetWorker, createCompactDocWorker, stopWorker, writeLog } from "./queues";
import { checkChromium } from "./render/headless";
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

  const storage = ObjectStorage.fromEnv(config);
  const imageMemoryBytes = config.WORKER_IMAGE_MEMORY_MB * 1024 * 1024;
  const imageLimits = effectiveImageLimits(imageMemoryBytes, {
    maxPixels: config.IMAGE_MAX_PIXELS,
    maxFrames: config.IMAGE_MAX_FRAMES,
    maxTotalPixels: config.IMAGE_MAX_TOTAL_PIXELS,
  });
  // Decoded images stay out of libvips' operation cache: memory is released after each job.
  sharp.cache(false);
  const libraries = new PublishedLibraries(db);
  const thumbnailsEnabled = await checkChromium().then(
    () => true,
    (error: unknown) => {
      writeLog({
        level: "error",
        message:
          "Thumbnails disabled: sandboxed Chromium startup failed. Check seccomp, user namespaces and the browser installation.",
        error: String(error),
      });
      return false;
    },
  );
  function renderSigningKey() {
    const issues = signingKeyIssues({
      production: config.NODE_ENV === "production",
      devKey: config.VIRTA_DEV_SIGNING_KEY === true,
      secrets: [["RENDER_SIGNING_SECRET", config.RENDER_SIGNING_SECRET]],
    });
    if (issues.length) throw new Error(issues[0]?.message);
    return {
      kid: config.RENDER_SIGNING_KEY_ID,
      secret: config.RENDER_SIGNING_SECRET ?? DEVELOPMENT_SIGNING_SECRET,
    };
  }
  const renders = new Worker(
    QUEUE_NAMES.render,
    async (job) => {
      const data = renderJob.parse(job.data);
      if (Date.now() >= data.expiresAt) return;
      const result = thumbnailsEnabled
        ? await renderProject(
            db,
            new URL(config.RENDER_ORIGIN_URL).origin,
            renderSigningKey(),
            data,
          )
        : { failure: "failed" };
      if (Date.now() < data.expiresAt)
        await redis.set(
          renderKey(data.requestId),
          JSON.stringify(renderResult.parse(result)),
          "EX",
          30,
        );
    },
    { connection: redis, concurrency: 1 },
  );
  renders.on("error", (error) =>
    writeLog({ level: "warn", message: "Render queue error", error: error.message }),
  );
  const thumbnailWorker = thumbnailsEnabled
    ? new Worker(
        QUEUE_NAMES.frameThumbnail,
        async (job) => {
          await frameThumbnail(
            db,
            storage,
            new URL(config.RENDER_ORIGIN_URL).origin,
            renderSigningKey(),
            frameThumbnailPayload.parse(job.data),
            libraries,
          );
        },
        { connection: redis, concurrency: 1 },
      )
    : undefined;
  thumbnailWorker?.on("error", (error) =>
    writeLog({ level: "warn", message: "Thumbnail queue error", error: error.message }),
  );
  thumbnailWorker?.on("failed", (job) =>
    writeLog({ level: "warn", message: "Thumbnail failed", jobId: job?.id }),
  );
  const gitWorker = new Worker(
    QUEUE_NAMES.gitImportBuild,
    (job) => buildGitImport(db, storage, job.data, config),
    { connection: redis, concurrency: 1 },
  );
  gitWorker.on("error", (error) =>
    writeLog({ level: "warn", message: "Git queue error", error: error.message }),
  );
  gitWorker.on("failed", (job) =>
    writeLog({ level: "warn", message: "Git import failed", jobId: job?.id }),
  );
  const downloads = new Worker(
    QUEUE_NAMES.export,
    async (job) => {
      await runExportJob(db, storage, exportJobPayload.parse(job.data), {
        origin: new URL(config.RENDER_ORIGIN_URL).origin,
        signingKey: renderSigningKey,
        publicBase: config.EXPORT_PUBLIC_BASE_URL,
        git: config,
      });
    },
    { connection: redis, concurrency: 1 },
  );
  downloads.on("error", (error) =>
    writeLog({ level: "error", message: "Export queue error", error: error.message }),
  );
  downloads.on("failed", (job, error) =>
    writeLog({ level: "error", message: "Export failed", jobId: job?.id, error: error.message }),
  );
  const workers = [
    gitWorker,
    downloads,
    await startVersionThinning(db, redis),
    await startExportSweep(db, storage, redis, config.EXPORT_RETENTION_DAYS),
    await startThumbnailSweep(db, storage, redis),
    await startCommentDigest(redis, () =>
      runCommentDigest(db, config.WEB_URL, (mail) => sendMail(config, mail)),
    ),
    renders,
    ...(thumbnailWorker ? [thumbnailWorker] : []),
    createCompactDocWorker({
      connection: redis,
      store: createCompactionStore(db),
      concurrency: config.WORKER_CONCURRENCY,
    }),
    createAssetWorker({
      queue: QUEUE_NAMES.assetSanitizeSvg,
      connection: redis,
      handle: ({ assetId }) =>
        sanitizeSvgAsset({ db, storage, maxBytes: config.SVG_MAX_BYTES }, assetId),
      concurrency: config.WORKER_CONCURRENCY,
    }),
    createAssetWorker({
      queue: QUEUE_NAMES.assetVariants,
      connection: redis,
      handle: ({ assetId }) => generateImageVariants({ db, storage, limits: imageLimits }, assetId),
      concurrency: Math.min(
        config.WORKER_CONCURRENCY,
        imageJobConcurrency(imageMemoryBytes, imageLimits),
      ),
    }),
  ];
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
      const drained = (
        await Promise.all(
          workers.map((worker) => stopWorker(worker, config.WORKER_SHUTDOWN_TIMEOUT_MS)),
        )
      ).every(Boolean);
      if (!drained) writeLog({ level: "error", message: "Shutdown timed out with active jobs" });
      server.closeAllConnections();
      await Promise.allSettled([
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
        redis.quit(),
        db.$client.end(),
        Promise.resolve(storage.close()),
      ]);
      return drained ? 0 : 1;
    })().then((code) => process.exit(code), fail);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

bootstrap().catch(fail);
