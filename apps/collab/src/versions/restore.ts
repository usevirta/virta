import { can, documentName } from "@virta/schema";
import { loadDocState, type Db } from "@virta/schema/db";
import { appendRestore } from "@virta/schema/db/restore";
import {
  executeRestore,
  RestoreJob,
  Restored,
  restoreKeys,
  type RestoreRequest,
} from "@virta/schema/db/restore-request";
import { ForbiddenError } from "@virta/schema/errors";
import * as Y from "yjs";
import { projectAccessOf, type ConnectionContext } from "../auth";
import { applyCommittedUpdate, writeLog } from "../persistence";
import type { ProjectVersions } from "./capture";
import type { Hocuspocus } from "@hocuspocus/server";
import type { LockRegistry } from "@virta/schema/lock-registry";
import type { Redis } from "ioredis";

type Dependencies = {
  db: Db;
  versions: ProjectVersions;
  server: Hocuspocus<ConnectionContext>;
  locks: LockRegistry;
};

function report(error: unknown) {
  writeLog({ level: "error", message: "Version restore processing failed", error: String(error) });
}

// Include CRDT dependencies from the other holders, even for a document loading at commit.
async function refresh(
  { db, server }: Dependencies,
  { projectId, userId }: RestoreRequest,
  changed: string[],
) {
  for (const docId of changed) {
    const name = documentName(docId);
    const live = server.documents.get(name) ?? (await server.loadingDocuments.get(name));
    if (!live) continue;
    const stored = await loadDocState(db, docId);
    if (!stored || live.isDestroyed) continue;
    const parts = stored.checkpoint ? [stored.checkpoint, ...stored.updates] : stored.updates;
    applyCommittedUpdate(live, Y.mergeUpdates(parts), {
      actor: { kind: "user", userId },
      owner: { kind: "project", projectId },
      docId,
      docKind: stored.kind,
      sessionId: null,
      role: null,
      canWrite: true,
    });
  }
}

async function commit(
  deps: Dependencies,
  request: RestoreRequest,
  checkLease: () => Promise<void>,
  events?: Redis,
) {
  const result = await appendRestore(
    {
      ...deps,
      ...(events ? { events } : {}),
      checkLease,
      authorize: async (tx) => {
        const access = await projectAccessOf(tx, request.projectId, request.userId);
        if (!access || !can(access.role, "editProject")) throw new ForbiddenError();
        return access.workspaceId;
      },
    },
    request,
  );
  return result;
}
export async function restoreVersion(deps: Dependencies, request: RestoreRequest) {
  const result = await commit(deps, request, () => Promise.resolve());
  await refresh(deps, request, result.changed);
  return result.safetyId;
}

export async function startRestoreResponder(
  redis: Redis,
  subscriber: Redis,
  prefix: string,
  instanceId: string,
  deps: Dependencies,
) {
  const keys = restoreKeys(prefix),
    channel = keys.worker(instanceId);
  const pending = new Set<Promise<void>>();
  const handle = async (topic: string, raw: string) => {
    if (topic === keys.committed) {
      const event = Restored.parse(JSON.parse(raw));
      await refresh(deps, event, event.changed);
    } else {
      const job = RestoreJob.parse(JSON.parse(raw));
      await executeRestore(
        redis,
        prefix,
        job,
        async (check) => {
          const result = await commit(deps, job, check, redis);
          // A reconnect can follow the status reply immediately. Refresh this holder
          // before releasing the lease. A delivery error cannot undo a committed restore.
          await refresh(deps, job, result.changed).catch(report);
          return result;
        },
        report,
      );
    }
  };
  const listener = (topic: string, raw: string) => {
    if (topic !== channel && topic !== keys.committed) return;
    const work = handle(topic, raw).catch(report);
    pending.add(work);
    void work.then(() => pending.delete(work));
  };
  subscriber.on("message", listener);
  await subscriber.subscribe(channel, keys.committed);
  return async () => {
    subscriber.off("message", listener);
    await subscriber.unsubscribe(channel, keys.committed);
    await Promise.allSettled(pending);
  };
}
