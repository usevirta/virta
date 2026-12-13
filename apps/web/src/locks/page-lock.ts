import { isApiError } from "../app/api-client";
import { holderFromLocked, holderInfo, sameHolder, type LockHolderInfo } from "./holder";
import type { LockApi } from "./lock-api";
import type { LockGrant, LockHolder } from "@virta/schema/locks";

/**
 * - `idle`: nobody here wants the lock (watchers may still know the holder).
 * - `acquiring`: asking for it.
 * - `held`: this client holds it and keeps it alive with heartbeats.
 * - `locked`: someone else holds it; retried until it is free.
 * - `denied`: the role cannot edit the project, never retried.
 * - `error`: the server could not be reached; retried.
 */
export type PageLockStatus = "idle" | "acquiring" | "held" | "locked" | "denied" | "error";

export type PageLockSnapshot = {
  status: PageLockStatus;
  /** The holder as last known: this user while `held`, someone else while `locked`. */
  holder: LockHolderInfo | null;
};

/** 10 · Multiplayer: the TTL is 60 s, so a 20 s heartbeat survives two lost beats. */
export const LOCK_HEARTBEAT_MS = 20_000;
/** How often a client that wants a lock held by someone else checks whether it is free. */
export const LOCK_RETRY_MS = 5_000;

export type PageLockTimings = {
  heartbeatMs: number;
  retryMs: number;
};

export const DEFAULT_LOCK_TIMINGS: PageLockTimings = {
  heartbeatMs: LOCK_HEARTBEAT_MS,
  retryMs: LOCK_RETRY_MS,
};

/** Why the lock is temporarily given up although consumers still want it. */
export type SuspendReason = "hidden" | "unload" | "stopped";

export type PageLock = {
  readonly objectId: string;
  getSnapshot: () => PageLockSnapshot;
  subscribe: (listener: () => void) => () => void;
  /** A consumer (edit mode, code editor) wants the lock; call the result when it no longer does. */
  retain: () => () => void;
  /** An indicator wants to know the holder; call the result when it no longer does. */
  watch: () => () => void;
  /**
   * The project poll's view of who holds this page; applied only while nobody here edits it
   * (`idle`), because a consumer reads the holder itself.
   */
  observe: (holder: LockHolder | null) => void;
  /**
   * The lock may have moved without this client releasing it (handed over to a requester, force
   * released, handed to this user): drop the grant without releasing it and read the holder now,
   * acquiring when it is free or already this user's.
   */
  recheck: () => void;
  /** Gives the lock up while `suspended`, keeping consumers; takes it again afterwards. */
  setSuspended: (reason: SuspendReason, suspended: boolean) => void;
  /** No consumer, watcher or pending acquisition. The owner may drop it. */
  unused: () => boolean;
  /** Releases a held lock and stops every timer; the lock cannot be used afterwards. */
  dispose: () => void;
};

export type PageLockOptions = {
  api: LockApi;
  objectId: string;
  /** The signed-in user, to tell their own locks apart. */
  selfId: string | null;
  timings?: Partial<PageLockTimings>;
  onUnused?: () => void;
};

const IDLE: PageLockSnapshot = { status: "idle", holder: null };

const errorCode = (error: unknown) => (isApiError(error) ? error.code : null);

/**
 * Client side of one page (or component) source lock (10 · Multiplayer). Consumers are counted:
 * the lock is acquired when the first one arrives, renewed every `heartbeatMs`, and released when
 * the last one leaves. A stale grant (409, e.g. the TTL ran out while the machine slept) is
 * re-acquired once; a 423 exposes the holder and retries every `retryMs` until the lock is free.
 */
export function createPageLock({
  api,
  objectId,
  selfId,
  timings,
  onUnused,
}: PageLockOptions): PageLock {
  const { heartbeatMs, retryMs } = { ...DEFAULT_LOCK_TIMINGS, ...timings };
  const listeners = new Set<() => void>();
  const suspended = new Set<SuspendReason>();
  let snapshot = IDLE;
  let consumers = 0;
  let watchers = 0;
  let grant: LockGrant | null = null;
  let acquiring = false;
  let disposed = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const set = (next: PageLockSnapshot) => {
    if (next.status === snapshot.status && sameHolder(next.holder, snapshot.holder)) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  const wanted = () => !disposed && consumers > 0 && suspended.size === 0;

  const stopHeartbeat = () => {
    if (heartbeat !== null) clearInterval(heartbeat);
    heartbeat = null;
  };
  const stopRetry = () => {
    if (retry !== null) clearTimeout(retry);
    retry = null;
  };

  const releaseGrant = (onUnload: boolean) => {
    const current = grant;
    grant = null;
    stopHeartbeat();
    if (current === null) return;
    if (onUnload) api.releaseOnUnload(objectId, current.token);
    // A release that fails is harmless: the lock expires after its TTL.
    else void api.release(objectId, current.token).catch(() => undefined);
  };

  const scheduleRetry = () => {
    stopRetry();
    retry = setTimeout(() => {
      retry = null;
      void checkAndAcquire();
    }, retryMs);
  };

  /** Someone else held the lock: look before asking, so a busy page costs one cheap read. */
  const checkAndAcquire = async (afterRelease = false) => {
    if (!wanted() || grant !== null || acquiring) return;
    try {
      const holder = await api.holder(objectId);
      if (!wanted() || grant !== null || acquiring) return;
      // Give the admin a chance to take a force-released lock before this editor retries.
      if (afterRelease && holder === null) {
        scheduleRetry();
        return;
      }
      if (holder === null || holder.actorId === selfId) {
        acquire();
        return;
      }
      set({ status: "locked", holder: holderInfo(holder, selfId) });
    } catch {
      if (!wanted()) return;
    }
    scheduleRetry();
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    heartbeat = setInterval(() => {
      const current = grant;
      if (current === null) return;
      api.heartbeat(objectId, current.token).then(
        () => undefined,
        (error: unknown) => {
          if (grant !== current) return;
          const code = errorCode(error);
          if (code === "conflict") {
            // Stale or expired: the grant is gone, ask once for a new one.
            grant = null;
            stopHeartbeat();
            acquire();
          } else if (code === "locked") {
            grant = null;
            stopHeartbeat();
            set({
              status: "locked",
              holder: holderFromLocked(isApiError(error) ? error.details : null),
            });
            scheduleRetry();
          }
          // Anything else (network): keep beating, the TTL leaves room for two misses.
        },
      );
    }, heartbeatMs);
  };

  const acquire = () => {
    if (acquiring || grant !== null) return;
    acquiring = true;
    stopRetry();
    set({ status: "acquiring", holder: snapshot.holder });
    api.acquire(objectId).then(
      (granted) => {
        acquiring = false;
        grant = granted;
        if (!wanted()) {
          releaseGrant(suspended.has("unload"));
          update();
          if (!consumers && !watchers) onUnused?.();
          return;
        }
        set({ status: "held", holder: holderInfo(granted, selfId) });
        startHeartbeat();
      },
      (error: unknown) => {
        acquiring = false;
        if (!wanted()) {
          update();
          if (!consumers && !watchers) onUnused?.();
          return;
        }
        const code = errorCode(error);
        if (code === "locked") {
          set({
            status: "locked",
            holder: holderFromLocked(isApiError(error) ? error.details : null),
          });
          // The error names the holder; the full record (agent or person) comes from a read.
          void refreshHolder();
          scheduleRetry();
        } else if (code === "forbidden" || code === "not_found" || code === "unauthenticated") {
          set({ status: "denied", holder: null });
        } else {
          set({ status: "error", holder: snapshot.holder });
          scheduleRetry();
        }
      },
    );
  };

  const refreshHolder = async () => {
    try {
      const holder = await api.holder(objectId);
      if (disposed || grant !== null || acquiring) return;
      if (wanted() && snapshot.status === "locked" && holder === null) return;
      set({
        status: wanted() ? snapshot.status : "idle",
        holder: holder === null ? null : holderInfo(holder, selfId),
      });
    } catch {
      // The next retry or project poll reads it again.
    }
  };

  /** Brings the lock in line with consumers and suspension. */
  const update = () => {
    if (wanted()) {
      if (grant === null && !acquiring && retry === null && snapshot.status !== "denied") {
        acquire();
      }
      return;
    }
    stopRetry();
    if (grant !== null) releaseGrant(suspended.has("unload"));
    if (!acquiring && snapshot.status !== "idle") {
      set({ status: "idle", holder: snapshot.status === "held" ? null : snapshot.holder });
    }
  };

  return {
    objectId,
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retain: () => {
      consumers += 1;
      update();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        consumers -= 1;
        update();
      };
    },
    watch: () => {
      watchers += 1;
      update();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        watchers -= 1;
        update();
      };
    },
    observe: (holder) => {
      if (disposed || consumers > 0 || grant !== null || acquiring || snapshot.status !== "idle") {
        return;
      }
      set({ status: "idle", holder: holder === null ? null : holderInfo(holder, selfId) });
    },
    recheck: () => {
      if (disposed) return;
      const wasHeld = grant !== null;
      grant = null;
      stopHeartbeat();
      stopRetry();
      // Revoke write access synchronously, even if the holder lookup is slow or fails.
      if (wasHeld) set({ status: wanted() ? "acquiring" : "idle", holder: null });
      if (wanted()) void checkAndAcquire(wasHeld);
      else void refreshHolder();
    },
    setSuspended: (reason, value) => {
      if (value === suspended.has(reason)) return;
      if (value) suspended.add(reason);
      else suspended.delete(reason);
      // Coming back: a lock that was denied stays denied, anything else is asked for again.
      update();
    },
    unused: () => !acquiring && consumers === 0 && watchers === 0,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopRetry();
      releaseGrant(suspended.has("unload"));
      listeners.clear();
    },
  };
}
