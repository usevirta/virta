import { commentMail, type Db } from "@virta/schema/db";
import { deliverCommentMail, type OutgoingMail } from "@virta/schema/mail";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import { lte, sql } from "drizzle-orm";
import { writeLog } from "../queues";

export async function runCommentDigest(
  db: Db,
  webUrl: string,
  send: (mail: OutgoingMail) => Promise<void>,
) {
  const recipients = await db
    .selectDistinct({ id: commentMail.userId })
    .from(commentMail)
    .where(lte(commentMail.dueAt, sql`now()`));
  const failures: unknown[] = [];
  for (const { id } of recipients) {
    try {
      await deliverCommentMail(db, id, webUrl, send);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Comment mail delivery failed");
}
export async function startCommentDigest(
  connection: ConnectionOptions,
  handle: () => Promise<void>,
) {
  const name = "comment-digest";
  const queue = new Queue(name, { connection });
  try {
    await queue.upsertJobScheduler(
      name,
      { every: 60000 },
      { name, opts: { removeOnComplete: true, removeOnFail: 100 } },
    );
  } finally {
    await queue.close();
  }
  const worker = new Worker(name, handle, { connection });
  worker.on("error", (error) =>
    writeLog({ level: "error", message: "Comment digest worker error", error: error.message }),
  );
  worker.on("failed", (_job, error) =>
    writeLog({ level: "warn", message: "Comment mail remains pending", error: error.message }),
  );
  return worker;
}
