import { createPageLock, type PageLock, type PageLockTimings } from "./page-lock";
import type { LockApi } from "./lock-api";
import type { LockHolder } from "@virta/schema/locks";
import type { Awareness } from "y-protocols/awareness";

/** 10 · Multiplayer: locks go after 60 s without activity; a hidden tab counts as inactive. */
export const HIDDEN_RELEASE_MS = 60_000;

/** How often the holders of the watched pages are refreshed, for the whole project at once. */
export const LOCK_WATCH_MS = 10_000;

/** A use of one lock; `lock` stays valid until `release`. */
export type PageLockLease = { lock: PageLock; release: () => void };

/** The page locks of one open project, shared by every consumer and indicator. */
export type PageLocks = {
  /** A consumer wants the lock of `objectId` (edit mode, code editor). */
  retain: (objectId: string) => PageLockLease;
  /** An indicator wants to know who holds `objectId`. */
  watch: (objectId: string) => PageLockLease;
  /** The lock of `objectId` may have moved meanwhile: read it again (see `PageLock.recheck`). */
  recheck: (objectId: string) => void;
  /** Starts following the tab's visibility and unload; locks are held only while started. */
  start: () => void;
  /** Gives every lock up (consumers are kept and get it back on `start`). */
  stop: () => void;
};

export type PageLocksOptions = {
  api: LockApi;
  selfId: string | null;
  timings?: Partial<PageLockTimings>;
  /** How long a hidden tab keeps its locks. */
  hiddenReleaseMs?: number;
  /** Period of the shared holder poll. */
  watchMs?: number;
  /** The document whose visibility and unload are followed; `globalThis.document` by default. */
  target?: Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;
  /** Where `pagehide`/`pageshow` fire; `globalThis.window` by default. */
  window?: Pick<Window, "addEventListener" | "removeEventListener">;
};

/**
 * Holders of watched pages come from one project-wide read every `watchMs` (paused while the tab
 * is hidden), not one request per page.
 *
 * One `PageLock` per object, created on first use and dropped when nobody uses it. While started
 * it releases every lock after the tab stayed hidden for `hiddenReleaseMs` (taking them back when
 * it is shown again) and on page unload through a keepalive request; locks whose release never
 * arrives expire after the server TTL.
 */
export function createPageLocks({
  api: rawApi,
  selfId,
  timings,
  hiddenReleaseMs = HIDDEN_RELEASE_MS,
  watchMs = LOCK_WATCH_MS,
  target = globalThis.document,
  window: win = globalThis.window,
}: PageLocksOptions): PageLocks & { connectAwareness: (awareness: Awareness) => () => void } {
  // Only announce that the project list changed. The API remains authoritative for
  // holder identity and permissions, including for peers without a source document.
  let announce: (() => void) | undefined;
  // A lock taken again while its release is still on the way would be handed the same grant
  // and then undone by that release: acquiring waits for the release of the same object.
  const releasing = new Map<string, Promise<unknown>>();
  const api: LockApi = {
    ...rawApi,
    acquire: (objectId) => {
      const pending = releasing.get(objectId);
      const grant =
        pending === undefined
          ? rawApi.acquire(objectId)
          : pending.then(() => rawApi.acquire(objectId));
      return grant.then((value) => {
        announce?.();
        return value;
      });
    },
    release: (objectId, token) => {
      const done = rawApi.release(objectId, token);
      const settled = done.then(
        () => announce?.(),
        () => undefined,
      );
      releasing.set(objectId, settled);
      void settled.then(() => {
        if (releasing.get(objectId) === settled) releasing.delete(objectId);
      });
      return done;
    },
  };
  const locks = new Map<string, PageLock>();
  let started = false;
  let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  // Applied to locks created later too.
  const suspendedFor = new Set<Parameters<PageLock["setSuspended"]>[0]>(["stopped"]);
  const isHidden = () => target.visibilityState === "hidden";

  // One poll for the whole project, alive while at least one indicator watches a page.
  let watching = 0;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let polling = false;
  let pendingRefresh = false;
  let holders: ReadonlyMap<string, LockHolder> | null = null;

  const poll = async () => {
    if (polling) {
      pendingRefresh = true;
      return;
    }
    polling = true;
    try {
      const rows = await api.list();
      holders = new Map(rows.map((row) => [row.objectId, row.holder]));
      for (const [objectId, lock] of locks) lock.observe(holders.get(objectId) ?? null);
    } catch {
      // Keep what is known; the next tick reads again.
    } finally {
      polling = false;
      const refresh = pendingRefresh;
      pendingRefresh = false;
      if (refresh && watching && !isHidden()) void poll();
    }
  };
  const syncPoll = () => {
    if (watching > 0 && pollTimer === null) {
      void poll();
      pollTimer = setInterval(() => {
        if (!isHidden()) void poll();
      }, watchMs);
    } else if (watching === 0 && pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
      holders = null;
    }
  };

  const suspendAll = (reason: Parameters<PageLock["setSuspended"]>[0], value: boolean) => {
    if (value) suspendedFor.add(reason);
    else suspendedFor.delete(reason);
    for (const lock of locks.values()) lock.setSuspended(reason, value);
  };

  const onVisibility = () => {
    if (hiddenTimer !== null) clearTimeout(hiddenTimer);
    hiddenTimer = null;
    if (isHidden()) {
      hiddenTimer = setTimeout(() => {
        hiddenTimer = null;
        suspendAll("hidden", true);
      }, hiddenReleaseMs);
    } else {
      suspendAll("hidden", false);
      if (pollTimer !== null) void poll();
    }
  };
  const onPageHide = () => {
    suspendAll("unload", true);
  };
  const onPageShow = () => {
    // Back from the back/forward cache: the document is alive again.
    suspendAll("unload", false);
  };

  const drop = (lock: PageLock) => {
    if (lock.unused() && locks.get(lock.objectId) === lock) {
      locks.delete(lock.objectId);
      lock.dispose();
    }
  };

  const lease = (objectId: string, claim: (lock: PageLock) => () => void): PageLockLease => {
    let lock = locks.get(objectId);
    if (lock === undefined) {
      // A remount during acquire must share the pending request. The server returns the
      // same token to the same user, so releasing an orphan grant would revoke both.
      const created = createPageLock({
        api,
        objectId,
        selfId,
        timings,
        onUnused: () => drop(created),
      });
      lock = created;
      for (const reason of suspendedFor) lock.setSuspended(reason, true);
      locks.set(objectId, lock);
    }
    const owned = lock;
    const done = claim(owned);
    return {
      lock: owned,
      release: () => {
        done();
        drop(owned);
      },
    };
  };

  return {
    connectAwareness: (awareness) => {
      const field = "pageLockRevision";
      const revisions = new Map<number, string>();
      let timer: ReturnType<typeof setTimeout> | undefined;
      type Changes = { added: number[]; updated: number[]; removed: number[] };
      const changed = ({ added, updated, removed }: Changes) => {
        const states = awareness.getStates();
        let dirty = false;
        for (const id of [...added, ...updated]) {
          if (id === awareness.clientID) continue;
          const revision: unknown = states.get(id)?.[field];
          if (typeof revision !== "string" || revisions.get(id) === revision) continue;
          revisions.set(id, revision);
          dirty = true;
        }
        for (const id of removed) if (revisions.delete(id)) dirty = true;
        if (!dirty || timer || !watching || isHidden()) return;
        // Coalesce bursts across pages, including changes during an in-flight read.
        timer = setTimeout(() => {
          timer = undefined;
          if (watching && !isHidden()) void poll();
        }, 150);
      };
      announce = () => awareness.setLocalStateField(field, crypto.randomUUID());
      awareness.on("change", changed);
      changed({ added: [...awareness.getStates().keys()], updated: [], removed: [] });
      return () => {
        announce = undefined;
        awareness.off("change", changed);
        clearTimeout(timer);
      };
    },
    retain: (objectId) => lease(objectId, (lock) => lock.retain()),
    watch: (objectId) => {
      const watched = lease(objectId, (lock) => lock.watch());
      if (holders !== null) watched.lock.observe(holders.get(objectId) ?? null);
      watching += 1;
      syncPoll();
      let released = false;
      return {
        lock: watched.lock,
        release: () => {
          if (released) return;
          released = true;
          watched.release();
          watching -= 1;
          syncPoll();
        },
      };
    },
    recheck: (objectId) => {
      locks.get(objectId)?.recheck();
    },
    start: () => {
      if (started) return;
      started = true;
      target.addEventListener("visibilitychange", onVisibility);
      win.addEventListener("pagehide", onPageHide);
      win.addEventListener("pageshow", onPageShow);
      suspendAll("stopped", false);
      onVisibility();
    },
    stop: () => {
      if (!started) return;
      started = false;
      target.removeEventListener("visibilitychange", onVisibility);
      win.removeEventListener("pagehide", onPageHide);
      win.removeEventListener("pageshow", onPageShow);
      if (hiddenTimer !== null) clearTimeout(hiddenTimer);
      hiddenTimer = null;
      suspendAll("hidden", false);
      suspendAll("stopped", true);
    },
  };
}
