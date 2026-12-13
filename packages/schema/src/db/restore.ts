import { isDeepStrictEqual } from "node:util";
import { and, eq, isNull } from "drizzle-orm";
import * as Y from "yjs";
import { publishAccessChanged, type AccessEventPublisher } from "../access-events";
import { ConflictError, ForbiddenError } from "../errors";
import { componentSourceDocId, projectDoc, migrateDoc } from "../index";
import { readSnapshot, type ProjectVersions } from "./project-versions";
import { agentSessions, projects, auditLog, docUpdates, users, type Db } from "./index";
import type { RestoreRequest } from "./restore-request";
import type { LockRegistry } from "../lock-registry";

function copy(value: unknown): unknown {
  if (value instanceof Y.Map || value instanceof Y.Array || value instanceof Y.Text)
    return value.clone();
  return structuredClone(value);
}
function reconcileMap(current: Y.Map<unknown>, target: Y.Map<unknown>) {
  for (const key of current.keys()) if (!target.has(key)) current.delete(key);
  for (const [key, value] of target) {
    const previous = current.get(key);
    if (previous instanceof Y.Map && value instanceof Y.Map) reconcileMap(previous, value);
    else if (previous instanceof Y.Text && value instanceof Y.Text) reconcileText(previous, value);
    else if (previous instanceof Y.Array && value instanceof Y.Array) {
      if (!isDeepStrictEqual(previous.toJSON(), value.toJSON())) {
        previous.delete(0, previous.length);
        previous.insert(0, value.toArray().map(copy));
      }
    } else if (!isDeepStrictEqual(previous, value)) current.set(key, copy(value));
  }
}
function reconcileText(current: Y.Text, target: Y.Text) {
  const before = current.toJSON(),
    after = target.toJSON();
  if (before === after) return;
  let start = 0,
    end = 0;
  while (start < Math.min(before.length, after.length) && before[start] === after[start]) start++;
  while (
    end < Math.min(before.length, after.length) - start &&
    before[before.length - end - 1] === after[after.length - end - 1]
  )
    end++;
  // Y.Text offsets are UTF-16. Keep surrogate pairs together at splice boundaries.
  if (start > 0 && before.charCodeAt(start - 1) >= 0xd800 && before.charCodeAt(start - 1) <= 0xdbff)
    start--;
  const suffix = before.charCodeAt(before.length - end);
  if (end > 0 && suffix >= 0xdc00 && suffix <= 0xdfff) end--;
  current.delete(start, before.length - start - end);
  current.insert(start, after.slice(start, after.length - end));
}

/** Make a fresh operation against the live CRDT identities, including tombstones. */
export function planRestore(live: Y.Doc, target: Y.Doc, root: boolean): Uint8Array | null {
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(live));
    if (root) migrateDoc(target);
    let update: Uint8Array | null = null;
    scratch.on("update", (delta: Uint8Array) => {
      update = delta;
    });
    scratch.transact(() => {
      for (const key of new Set([...target.share.keys(), ...scratch.share.keys()])) {
        if (root) reconcileMap(scratch.getMap(key), target.getMap(key));
        else reconcileText(scratch.getText(key), target.getText(key));
      }
    }, "restore");
    return update;
  } finally {
    scratch.destroy();
  }
}

/** Root metadata can remove or retarget a locked source without editing its text. */
function metadataLocks(rootId: string, live: Y.Doc, target: Y.Doc) {
  const current = projectDoc(live),
    old = projectDoc(target);
  const affected = new Set<string>();
  const pages = current.pages,
    prior = old.pages;
  for (const id of new Set([...pages.ids(), ...prior.ids()])) {
    const a = pages.get(id),
      b = prior.get(id);
    if (!isDeepStrictEqual(a, b))
      for (const page of [a, b]) if (page?.sourceDocId) affected.add(page.sourceDocId);
  }
  const components = current.library.record("components"),
    saved = old.library.record("components");
  for (const id of new Set([...(components?.ids() ?? []), ...(saved?.ids() ?? [])])) {
    if (!isDeepStrictEqual(components?.get(id), saved?.get(id)))
      affected.add(componentSourceDocId(rootId, id));
  }
  return affected;
}

type Dependencies = {
  db: Db;
  versions: ProjectVersions;
  locks: LockRegistry;
  events?: AccessEventPublisher;
  checkLease?: () => Promise<void>;
  authorize: (tx: Pick<Db, "select">) => Promise<string>;
};

/** Reconcile against the flushed recovery point, including edits made on other holders. */
export async function appendRestore(
  { db, versions, locks, authorize, checkLease, events }: Dependencies,
  {
    projectId,
    versionId,
    userId,
    requestId,
    actorKind = "user",
  }: RestoreRequest & { requestId?: string },
) {
  const snapshot = await versions.loadProjectVersion(projectId, versionId);
  const [user] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  if (!user) throw new ForbiddenError();
  // Drain writers admitted before the lease, without invalidating their sessions.
  // Session creation shares the project row and writers share their session row.
  const active = and(eq(agentSessions.projectId, projectId), isNull(agentSessions.endedAt));
  let ended: string[] = [];
  await db.transaction(async (tx) => {
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("no key update");
    await authorize(tx);
    await checkLease?.();
    await tx
      .select({ id: agentSessions.id })
      .from(agentSessions)
      .where(active)
      .for("no key update");
  });
  const release: (() => Promise<boolean>)[] = [];
  const changed: string[] = [];
  try {
    const safety = await versions.captureProjectVersion(
      projectId,
      "named",
      "Before restore",
      undefined,
      userId,
      async (safetyId, tx) => {
        const workspaceId = await authorize(tx);
        const current = await readSnapshot(tx, projectId, safetyId);
        const affected = new Set<string>();
        for (const [docId, state] of [
          [snapshot.root.docId, snapshot.root.state] as const,
          ...snapshot.sources,
        ]) {
          const root = docId === snapshot.root.docId;
          const before =
            root && docId === current.root.docId ? current.root.state : current.sources.get(docId);
          if (!before) throw new ConflictError("Version source no longer belongs to project");
          const live = new Y.Doc(),
            target = new Y.Doc();
          try {
            Y.applyUpdate(live, before);
            Y.applyUpdate(target, state);
            const update = planRestore(live, target, root);
            if (!update) continue;
            if (root) {
              for (const id of metadataLocks(docId, live, target))
                if (current.sources.has(id)) affected.add(id);
            } else affected.add(docId);
            await tx.insert(docUpdates).values({ docId, update, actorId: userId, actorKind });
            changed.push(docId);
          } finally {
            live.destroy();
            target.destroy();
          }
        }
        const grants = new Map<string, string>();
        for (const id of [...affected].sort()) {
          const { acquired, grant } = await locks.acquireWithStatus(projectId, id, {
            actorId: userId,
            actorName: user.name,
            actorKind: "user",
          });
          grants.set(id, grant.token);
          if (acquired) release.push(() => locks.release(projectId, id, userId, grant.token));
        }
        await tx.insert(auditLog).values({
          workspaceId,
          actorId: userId,
          actorKind,
          action: "version.restore",
          target: versionId,
          meta: { projectId, safetyId, requestId, changed },
        });
        await Promise.all(
          [...grants].map(([id, token]) => locks.heartbeat(projectId, id, userId, token)),
        );
        if (changed.length) {
          const sessions = await tx
            .update(agentSessions)
            .set({ endedAt: new Date() })
            .where(active)
            .returning({ id: agentSessions.id });
          ended = sessions.map(({ id }) => id);
        }
        await checkLease?.();
      },
      true,
    );
    if (!safety) throw new Error("Missing safety version");
    // Delivery failures cannot undo the committed restore.
    if (ended.length)
      await Promise.allSettled([
        locks.releaseProjectAgents(projectId, ended),
        events && publishAccessChanged(events, { projectId }),
      ]);
    return { safetyId: safety.id, changed };
  } finally {
    await Promise.allSettled(release.map((f) => f()));
  }
}
