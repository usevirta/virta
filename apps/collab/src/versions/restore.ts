import { can, documentName, parseDocumentName } from "@virta/schema";
import { loadDocState, type Db } from "@virta/schema/db";
import { appendRestore } from "@virta/schema/db/restore";
import {
  executeRestore,
  RestoreJob,
  Restored,
  restoreKeys,
  RESULT_TTL,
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

// A document can see the same commit locally, over Pub/Sub and on reconnect.
// Keep the request history only for the lifetime of the live replica.
const refreshed = new WeakMap<Y.Doc, Map<string, number>>();

// Include CRDT dependencies from the other holders, even for a document loading at commit.
async function refresh(
  { db, server }: Dependencies,
  { projectId, userId, requestId }: RestoreRequest & { requestId?: string },
  changed: string[],
) {
  for (const docId of changed) {
    const name = documentName(docId);
    const live = server.documents.get(name) ?? (await server.loadingDocuments.get(name));
    if (!live || live.isDestroyed) continue;
    const seen = refreshed.get(live) ?? new Map<string, number>();
    const key = requestId && userId + ":" + requestId;
    if (key) {
      const now = Date.now();
      for (const [id, expiry] of seen) {
        if (expiry > now) break;
        seen.delete(id);
      }
      if (seen.has(key)) continue;
      seen.set(key, now + RESULT_TTL * 1000);
      refreshed.set(live, seen);
    }
    try {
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
    } catch (error) {
      if (key) seen.delete(key);
      report(error);
    }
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
  const catchUp = async () => {
    // Subscribe before reading the markers so a concurrent commit cannot fall in a gap.
    await subscriber.subscribe(channel, keys.committed);
    const { server } = deps;
    const names = new Set([...server.documents.keys(), ...server.loadingDocuments.keys()]);
    const ids = [...names].map(parseDocumentName).filter((id) => id !== null);
    if (!ids.length) return;
    const markers = await redis.mget(...ids.map(keys.latest));
    for (const [index, raw] of markers.entries()) {
      if (raw) await refresh(deps, RestoreJob.parse(JSON.parse(raw)), [ids[index]!]);
    }
  };
  const track = (task: Promise<void>) => {
    const work = task.catch(report);
    pending.add(work);
    void work.then(() => pending.delete(work));
  };
  const listener = (topic: string, raw: string) => {
    if (topic === channel || topic === keys.committed) track(handle(topic, raw));
  };
  const onReady = () => track(catchUp());
  subscriber.on("message", listener);
  await subscriber.subscribe(channel, keys.committed);
  subscriber.on("ready", onReady);
  return async () => {
    subscriber.off("ready", onReady);
    subscriber.off("message", listener);
    await subscriber.unsubscribe(channel, keys.committed);
    await Promise.allSettled(pending);
  };
}
