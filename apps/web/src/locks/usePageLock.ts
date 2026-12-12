import { can, Page, type PageId, type ProjectDocAccessor, type ProjectRole } from "@virta/schema";
import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { usePageSource } from "../collab/usePageSource";
import { useYValue } from "../collab/useYValue";
import type { LockHolderInfo } from "./holder";
import type { LockRequestApi } from "./lock-requests-api";
import type { PageLock, PageLockSnapshot } from "./page-lock";
import type { PageLocks } from "./page-locks";

export type PageLocksContextValue = {
  locks: PageLocks;
  /** Resolves pages to their source documents, for indicators that start from a page id. */
  project: ProjectDocAccessor;
  /** Request control and force release; absent where the banner offers no actions. */
  requests?: LockRequestApi;
  /** Keeps incoming prompts inside the active component dialog's focus scope. */
  setPromptHost?: (host: HTMLDivElement | null) => void;
  /** The user's role on the project: who may ask for control or force release. */
  role?: ProjectRole;
};

/** The open project's page locks; provided by the editor route, null outside a project. */
export const PageLocksContext = createContext<PageLocksContextValue | null>(null);

export type PageLockState = PageLockSnapshot & {
  /** This client holds the lock. */
  holdsLock: boolean;
  /**
   * The page sources may be written: the lock is held AND the collab server already switched the
   * connection to writable (10 · Multiplayer). Code that writes page sources checks this.
   */
  canWrite: boolean;
  /**
   * `canWrite` read when called rather than at render: a write triggered by a click checks it, so
   * a lock lost since the last render writes nothing.
   */
  canWriteNow: () => boolean;
  /** Someone else holds the lock: show the read-only indicator with `holder`. */
  lockedBy: LockHolderInfo | null;
};

const IDLE: PageLockSnapshot = { status: "idle", holder: null };
const NO_SUBSCRIPTION = () => () => undefined;
const IDLE_SNAPSHOT = () => IDLE;

type LeaseStore = {
  subscribe: (onChange: () => void) => () => void;
  getSnapshot: () => PageLockSnapshot;
};

/** Holds a lease (retain or watch) exactly while subscribed, like the page source store. */
function createLeaseStore(
  locks: PageLocks,
  objectId: string,
  kind: "retain" | "watch",
): LeaseStore {
  let lock: PageLock | null = null;
  return {
    subscribe: (onChange) => {
      const lease = kind === "retain" ? locks.retain(objectId) : locks.watch(objectId);
      lock = lease.lock;
      const unsubscribe = lease.lock.subscribe(onChange);
      onChange();
      return () => {
        unsubscribe();
        lock = null;
        lease.release();
      };
    },
    getSnapshot: () => lock?.getSnapshot() ?? IDLE,
  };
}

function useLeaseStore(objectId: string | null, kind: "retain" | "watch"): LeaseStore | null {
  const locks = useContext(PageLocksContext)?.locks ?? null;
  return useMemo(
    () => (locks === null || objectId === null ? null : createLeaseStore(locks, objectId, kind)),
    [locks, objectId, kind],
  );
}

function useLeaseSnapshot(store: LeaseStore | null): PageLockSnapshot {
  return useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? IDLE_SNAPSHOT,
    store?.getSnapshot ?? IDLE_SNAPSHOT,
  );
}

function useLease(objectId: string | null, kind: "retain" | "watch"): PageLockSnapshot {
  return useLeaseSnapshot(useLeaseStore(objectId, kind));
}

const lockedBy = (snapshot: PageLockSnapshot) =>
  snapshot.holder !== null && !snapshot.holder.mine && snapshot.status !== "held"
    ? snapshot.holder
    : null;

/**
 * The lock of a page source (`sourceDocId`) for a consumer that edits it: edit mode or the code
 * editor (10 · Multiplayer, 03 · Frame modes). While `active` the lock is acquired, kept alive and
 * the source subdocument is open; it is released when every active consumer is gone (deselect,
 * close), or by the tab (hidden for a while, unload).
 */
export function usePageLock(sourceDocId: string | null, active: boolean): PageLockState {
  const objectId = active ? sourceDocId : null;
  const store = useLeaseStore(objectId, "retain");
  const snapshot = useLeaseSnapshot(store);
  const source = usePageSource(objectId);
  const holdsLock = snapshot.status === "held";
  const role = useContext(PageLocksContext)?.role;
  // Only the isolated replica is editable while disconnected. A server lease is still
  // mandatory for replay and for any write through a live connection.
  const local =
    active &&
    source.status === "offline" &&
    source.openable === true &&
    !source.denied &&
    !source.failure &&
    !!role &&
    can(role, "editProject") &&
    snapshot.status !== "denied" &&
    snapshot.status !== "locked";
  const writable = source.openable === true && !source.readOnly && !source.denied;
  // The lease is read live; the connection turns read-only only after the lease is gone.
  const canWriteNow = useCallback(
    () => local || (writable && store?.getSnapshot().status === "held"),
    [store, writable, local],
  );
  return {
    ...snapshot,
    holdsLock,
    canWrite: local || (holdsLock && writable),
    canWriteNow,
    lockedBy: lockedBy(snapshot),
  };
}

/** Who else holds the lock of a page source, for indicators (frame badges); null when nobody. */
export function usePageLockHolder(sourceDocId: string | null): LockHolderInfo | null {
  return lockedBy(useLease(sourceDocId, "watch"));
}

/**
 * This client holds the lock of a page source (an edit mode or code editor of this tab acquired
 * it). Watching never acquires anything.
 */
export function useHoldsPageLock(sourceDocId: string | null): boolean {
  return useLease(sourceDocId, "watch").status === "held";
}

/** The source document of a page of the open project; null while unknown. */
export function usePageSourceDocId(pageId: PageId | null | undefined): string | null {
  const project = useContext(PageLocksContext)?.project ?? null;
  return (
    useYValue(project?.pages.y ?? null, () => {
      if (!project || !pageId) return null;
      const parsed = Page.safeParse(project.pages.get(pageId));
      return parsed.success ? parsed.data.sourceDocId : null;
    }) ?? null
  );
}
