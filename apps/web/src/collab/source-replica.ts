import * as Y from "yjs";
import type { DraftStore, OfflineStore } from "./offline";
import type { CollabSnapshot, DocConnection } from "./provider";
import type { PageLockLease, PageLocks } from "../locks/page-locks";

type Transport = DocConnection & {
  sendUpdate: (update: Uint8Array) => void;
  resetRejection: () => void;
};
const connected = (state: CollabSnapshot) =>
  state.status === "synced" || state.status === "syncing";

/**
 * Hocuspocus answers sync step 1 even before authentication. Its document must contain
 * only server data. Edit a separate replica and advance the transport document only
 * from the server's own broadcasts (which include the writer).
 */
export function sourceReplica(
  id: string,
  wire: Transport,
  drafts: DraftStore,
  cache?: OfflineStore,
  locks?: Pick<PageLocks, "retain" | "recheck">,
): DocConnection {
  let local = new Y.Doc();
  let state = wire.getSnapshot();
  let ready = !cache;
  let closed = false;
  let restored = false;
  let sending = false;
  let aligned = false;
  let baseline: Y.Snapshot | undefined;
  let base: Y.Snapshot | undefined;
  const listeners = new Set<() => void>();

  let lease: PageLockLease | undefined;
  let unsubscribeLock: (() => void) | undefined;

  function releaseLease() {
    unsubscribeLock?.();
    unsubscribeLock = undefined;
    lease?.release();
    lease = undefined;
  }

  function lockLost() {
    if (!lease && locks) {
      lease = locks.retain(id);
      // A grant remembered through a disconnect may have expired.
      if (lease.lock.getSnapshot().status === "held") locks.recheck(id);
      unsubscribeLock = lease.lock.subscribe(refresh);
    }
    const status = lease?.lock.getSnapshot().status;
    return status === "locked" || status === "denied";
  }

  function writable(current: CollabSnapshot) {
    return !current.readOnly && (!lease || lease.lock.getSnapshot().status === "held");
  }

  let scheduled = false;
  function persist() {
    if (scheduled || !cache || !restored) return;
    scheduled = true;
    queueMicrotask(flush);
  }

  function flush() {
    if (!scheduled) return;
    scheduled = false;
    if (!cache || cache.cleared() || !restored) return;
    cache.save(id, {
      update: Y.encodeStateAsUpdate(local),
      readOnly: state.readOnly,
      base: base && Y.encodeSnapshot(base),
    });
  }

  function edit(update: Uint8Array, origin: unknown) {
    if (origin === wire) return;
    base ??= baseline ?? Y.snapshot(wire.doc);
    persist();
    const current = wire.getSnapshot();
    if (connected(current) && !current.rejected && writable(current)) {
      sending = true;
      wire.sendUpdate(update);
    } else refresh();
  }

  function replace() {
    local.off("update", edit);
    local.destroy();
    local = new Y.Doc();
    local.on("update", edit);
    base = undefined;
    sending = false;
  }

  function refresh() {
    if (!ready || closed) return;
    const current = wire.getSnapshot();
    if (!connected(current)) {
      releaseLease();
      if (aligned) baseline = Y.snapshot(wire.doc);
      sending = false;
      aligned = false;
    }
    let replay: Uint8Array | undefined;
    if (connected(current) && current.openable) {
      if (base) {
        const server = Y.snapshot(wire.doc);
        // An acknowledgement may precede the broadcast. The server must contain
        // all local structs and deletions before the durable copy can be retired.
        const identical = Y.equalSnapshots(server, Y.snapshot(local));
        if (
          identical ||
          (current.status === "synced" &&
            Y.snapshotContainsUpdate(
              server,
              Y.encodeStateAsUpdate(local, Y.encodeStateVector(wire.doc)),
            ))
        ) {
          if (current.status === "synced") {
            base = undefined;
            sending = false;
            aligned = identical;
            baseline = undefined;
          }
        } else if (
          current.rejected ||
          (!sending &&
            (!Y.equalSnapshots(base, server) || ((current.readOnly || lease) && lockLost())))
        ) {
          drafts.keep(id, local);
          replace();
          aligned = false;
        } else if (!sending && writable(current)) {
          sending = true;
          replay = Y.encodeStateAsUpdate(local, Y.encodeStateVector(wire.doc));
        }
      }
      if (!base && !aligned) {
        // A restored clean cache may predate a checkpoint replacement.
        if (
          baseline &&
          !Y.snapshotContainsUpdate(
            Y.snapshot(wire.doc),
            Y.encodeStateAsUpdate(local, Y.encodeStateVector(wire.doc)),
          )
        )
          replace();
        Y.applyUpdate(local, Y.encodeStateAsUpdate(wire.doc), wire);
        aligned = true;
        baseline = undefined;
      }
      restored = true;
    }
    if (!base) releaseLease();
    state = {
      ...current,
      rejected: false,
      pendingLocal: !!base,
      openable: restored ? true : current.openable,
      status:
        restored && current.status === "connecting"
          ? "offline"
          : base && current.status === "synced"
            ? "syncing"
            : current.status,
    };
    persist();
    if (current.rejected) wire.resetRejection();
    if (replay) wire.sendUpdate(replay);
    for (const listener of listeners) listener();
  }

  function remote(update: Uint8Array) {
    if (!ready || !connected(wire.getSnapshot())) return;
    // Keep an unacknowledged version intact if the next broadcast belongs to
    // a different writer and our own update is about to be rejected.
    if (!base) Y.applyUpdate(local, update, wire);
    refresh();
  }

  local.on("update", edit);
  wire.doc.on("update", remote);
  const stop = wire.subscribe(refresh);
  if (cache)
    void cache.load(id).then((saved) => {
      if (closed) return;
      if (saved) {
        Y.applyUpdate(local, saved.update, wire);
        base = saved.base && Y.decodeSnapshot(saved.base);
        baseline = base ?? Y.snapshot(local);
        restored = true;
      }
      ready = true;
      refresh();
    });
  else refresh();
  return {
    get doc() {
      return local;
    },
    awareness: wire.awareness,
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    destroy() {
      closed = true;
      if (!cache?.cleared()) flush();
      else scheduled = false;
      releaseLease();
      stop();
      wire.doc.off("update", remote);
      wire.destroy();
      local.destroy();
      listeners.clear();
    },
  };
}
