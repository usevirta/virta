import { paginateListObjectsV2 } from "@aws-sdk/client-s3";
import { exportJobs, type Db } from "@virta/schema/db";
import { QUEUE_NAMES } from "@virta/schema/queues";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { and, eq, inArray, lt } from "drizzle-orm";
import { writeLog } from "../queues";
import type { ObjectStorage } from "@virta/schema/storage";

export async function sweepExports(
  db: Db,
  storage: Pick<ObjectStorage, "client" | "bucket" | "delete">,
  retentionDays: number,
  now = Date.now(),
) {
  const cutoff = new Date(now - retentionDays * 86_400_000);
  // Project deletion and interrupted uploads can leave archives without a job row.
  const pages = paginateListObjectsV2(
    { client: storage.client },
    { Bucket: storage.bucket, Prefix: "exports/" },
  );
  for await (const page of pages) {
    for (const { Key, LastModified } of page.Contents ?? []) {
      if (
        Key?.startsWith("exports/") &&
        Key.endsWith(".zip") &&
        !Key.split("/").includes("..") &&
        LastModified &&
        LastModified < cutoff
      ) {
        await storage.delete(Key);
      }
    }
  }

  // Check status in the DELETE so a worker claiming a queued job wins the race.
  await db
    .delete(exportJobs)
    .where(
      and(
        eq(exportJobs.target, "download"),
        inArray(exportJobs.status, ["succeeded", "failed", "queued"]),
        lt(exportJobs.createdAt, cutoff),
      ),
    );
}

export async function startExportSweep(
  db: Db,
  storage: ObjectStorage,
  connection: ConnectionOptions,
  retentionDays: number,
) {
  const name = QUEUE_NAMES.sweepExports;
  const queue = new Queue(name, { connection });
  try {
    await queue.upsertJobScheduler(
      "daily",
      { pattern: "0 4 * * *", tz: "UTC" },
      {
        name,
        opts: {
          removeOnComplete: 7,
          removeOnFail: 30,
          attempts: 3,
          backoff: { type: "exponential", delay: 60000 },
        },
      },
    );
  } finally {
    await queue.close();
  }
  const worker = new Worker(name, () => sweepExports(db, storage, retentionDays), { connection });
  worker.on("failed", (_job, error) =>
    writeLog({ level: "error", message: "Export sweep failed", error: error.message }),
  );
  worker.on("error", (error) =>
    writeLog({ level: "warn", message: "Export sweep worker error", error: error.message }),
  );
  return worker;
}
