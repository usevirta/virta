import { z } from "zod";
import { ConflictError, ForbiddenError, LockedError, NotFoundError } from "../errors";

export const RestoreRequest = z.object({
  projectId: z.uuid(),
  versionId: z.uuid(),
  userId: z.uuid(),
  actorKind: z.enum(["agent", "user"]).optional(),
});
export type RestoreRequest = z.infer<typeof RestoreRequest>;
export const RestoreReply = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), safetyId: z.uuid() }),
  z.object({ status: z.literal("locked"), holder: z.string(), since: z.string() }),
  z.object({ status: z.enum(["not_found", "conflict", "failed", "forbidden"]) }),
]);
export type RestoreReply = z.infer<typeof RestoreReply>;
export const RestoreJob = RestoreRequest.extend({ requestId: z.uuid() });
export type RestoreJob = z.infer<typeof RestoreJob>;
export const Restored = RestoreJob.extend({ changed: z.array(z.uuid()) });
export const RESULT_TTL = 86400;
export function restoreKeys(prefix: string) {
  const channel = prefix + "version-restore";
  return {
    worker: (instance: string) => channel + ":worker:" + instance,
    committed: channel + ":committed",
    lock: (projectId: string) => channel + ":lock:" + projectId,
    version: (projectId: string, userId: string, requestId: string) =>
      [channel, "version", projectId, userId, requestId].join(":"),
    reply: ({ projectId, userId, versionId, requestId }: RestoreJob) =>
      [channel, projectId, userId, versionId, requestId].join(":"),
  };
}
interface JobRedis {
  eval(script: string, numkeys: number, ...args: string[]): Promise<unknown>;
  publish(channel: string, message: string): Promise<unknown>;
}

/** Claim once even if a notification is duplicated. Only the owner may release the project. */
export async function executeRestore(
  redis: JobRedis,
  prefix: string,
  job: RestoreJob,
  run: (checkLease: () => Promise<void>) => Promise<{ changed: string[]; safetyId: string }>,
  report: (error: unknown) => void,
) {
  const keys = restoreKeys(prefix),
    reply = keys.reply(job),
    lock = keys.lock(job.projectId);
  const claimed = await redis.eval(
    `
 if redis.call('get',KEYS[1]) ~= 'queued' then return 0 end
 if not redis.call('set',KEYS[2],KEYS[1],'NX','EX',600) then
   redis.call('set',KEYS[1],ARGV[1],'EX',ARGV[2])
   return 0
 end
 redis.call('set',KEYS[1],'pending','EX',ARGV[2])
 return 1`,
    2,
    reply,
    lock,
    JSON.stringify({ status: "conflict" }),
    String(RESULT_TTL),
  );
  if (!claimed) return;
  const checkLease = async () => {
    if (
      !(await redis.eval("return redis.call('get',KEYS[1]) == ARGV[1] and 1 or 0", 1, lock, reply))
    )
      throw new ConflictError("Restore lease expired");
  };
  let result: RestoreReply;
  try {
    const { safetyId, changed } = await run(checkLease);
    result = { status: "ok", safetyId };
    // The commit is final even if notification delivery fails.
    if (changed.length)
      await redis.publish(keys.committed, JSON.stringify({ ...job, changed })).catch(report);
  } catch (e) {
    if (e instanceof LockedError) result = { status: "locked", holder: e.holder, since: e.since };
    else if (e instanceof ConflictError) result = { status: "conflict" };
    else if (e instanceof ForbiddenError) result = { status: "forbidden" };
    else if (e instanceof NotFoundError) result = { status: "not_found" };
    else {
      report(e);
      result = { status: "failed" };
    }
  }
  await redis.eval(
    `
 if redis.call('get',KEYS[1]) == 'pending' then redis.call('set',KEYS[1],ARGV[1],'EX',ARGV[2]) end
 if redis.call('get',KEYS[2]) == KEYS[1] then redis.call('del',KEYS[2]) end`,
    2,
    reply,
    lock,
    JSON.stringify(result),
    String(RESULT_TTL),
  );
}
