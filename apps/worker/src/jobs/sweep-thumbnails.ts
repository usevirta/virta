import { paginateListObjectsV2, type ListObjectsV2Output } from "@aws-sdk/client-s3";
import { frameThumbnails, type Db } from "@virta/schema/db";
import { QUEUE_NAMES } from "@virta/schema/queues";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { inArray } from "drizzle-orm";
import { writeLog } from "../queues";
import type { ObjectStorage } from "@virta/schema/storage";

async function sweepThumbnails(db: Db, storage: ObjectStorage) {
  const pages = paginateListObjectsV2(
    { client: storage.client },
    { Bucket: storage.bucket, Prefix: "thumbs/" },
  );
  for await (const page of pages) {
    await sweepPage(page, storage, async (keys) => {
      const rows = await db
        .select({ key: frameThumbnails.objectKey })
        .from(frameThumbnails)
        .where(inArray(frameThumbnails.objectKey, keys));
      return new Set(rows.map((row) => row.key));
    });
  }
}

export async function sweepPage(
  page: ListObjectsV2Output,
  storage: Pick<ObjectStorage, "delete">,
  referenced: (keys: string[]) => Promise<ReadonlySet<string | null>>,
  now = Date.now(),
) {
  // Leave uploads time to commit their row and outstanding signed URLs time to expire.
  const cutoff = now - 24 * 60 * 60 * 1000;
  const keys = (page.Contents ?? []).flatMap(({ Key, LastModified }) =>
    Key?.startsWith("thumbs/") && LastModified && LastModified.getTime() < cutoff ? [Key] : [],
  );
  if (!keys.length) return;
  const live = await referenced(keys);
  for (const key of keys) if (!live.has(key)) await storage.delete(key);
}

export async function startThumbnailSweep(
  db: Db,
  storage: ObjectStorage,
  connection: ConnectionOptions,
) {
  const name = QUEUE_NAMES.sweepThumbnails;
  const queue = new Queue(name, { connection });
  try {
    await queue.upsertJobScheduler(
      "daily",
      { pattern: "0 3 * * *", tz: "UTC" },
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
  const worker = new Worker(name, () => sweepThumbnails(db, storage), { connection });
  worker.on("failed", (_job, error) =>
    writeLog({ level: "error", message: "Thumbnail sweep failed", error: error.message }),
  );
  worker.on("error", (error) =>
    writeLog({ level: "warn", message: "Thumbnail sweep worker error", error: error.message }),
  );
  return worker;
}
