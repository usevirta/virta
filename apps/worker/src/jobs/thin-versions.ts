import { type Db } from "@virta/schema/db";
import { QUEUE_NAMES } from "@virta/schema/queues";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { sql } from "drizzle-orm";
import { writeLog } from "../queues";

export async function thinVersions(db: Db, now = new Date()): Promise<number> {
  const result = await db.execute(sql`
    with ranked as (
      select id, row_number() over (
        partition by project_id, (created_at at time zone 'UTC')::date
        order by created_at desc, id desc
      ) as position
      from project_versions where kind = 'auto'
      and created_at < ${now.toISOString()}::timestamptz - interval '720 hours'
    )
    delete from project_versions v using ranked r
    where v.id = r.id and v.kind = 'auto' and r.position > 1
  `);
  return result.rowCount ?? 0;
}

export async function startVersionThinning(db: Db, connection: ConnectionOptions) {
  const queue = new Queue(QUEUE_NAMES.thinVersions, { connection });
  try {
    await queue.upsertJobScheduler(
      "daily",
      { pattern: "0 0 * * *", tz: "UTC" },
      {
        name: QUEUE_NAMES.thinVersions,
        opts: {
          attempts: 3,
          backoff: { type: "exponential", delay: 1000 },
          removeOnComplete: 7,
          removeOnFail: 30,
        },
      },
    );
  } finally {
    await queue.close();
  }
  const worker = new Worker(QUEUE_NAMES.thinVersions, () => thinVersions(db), { connection });
  worker.on("failed", (job, error) =>
    writeLog({
      level: "error",
      message: "Version thinning failed",
      jobId: job?.id,
      error: error.message,
    }),
  );
  worker.on("error", (error) =>
    writeLog({ level: "warn", message: "Version thinning worker error", error: error.message }),
  );
  return worker;
}
