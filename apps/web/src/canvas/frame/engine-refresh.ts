/**
 * Asks the frame environment for a fresh render origin manifest when a frame needs the snapshot
 * engine and did not get it (see `frame-env.ts`, which registers how). Kept apart from the
 * environment so frames can ask without depending on how it is loaded.
 */
let refresher: (() => void) | null = null;

/** Registers what `refreshSnapshotEngine` runs (null: nothing). */
export function setSnapshotEngineRefresher(next: (() => void) | null): void {
  refresher = next;
}

/** The snapshot engine is missing or did not load in a frame: look for a newer one. */
export function refreshSnapshotEngine(): void {
  refresher?.();
}

/**
 * After a frame's snapshot engine failed: the refreshes tried, at these delays from each other,
 * while the frame still shows the failure. A manifest that changed reloads the frame; after the
 * last one, the failure stays until the frame reloads for another reason.
 */
export const SNAPSHOT_ENGINE_RETRY_DELAYS_MS = [5_000, 10_000, 30_000];

/** Refreshes now, then at `SNAPSHOT_ENGINE_RETRY_DELAYS_MS`; returns what cancels the rest. */
export function retrySnapshotEngine(): () => void {
  refreshSnapshotEngine();
  let at = 0;
  const timers = SNAPSHOT_ENGINE_RETRY_DELAYS_MS.map((delay) => {
    at += delay;
    return setTimeout(refreshSnapshotEngine, at);
  });
  return () => {
    for (const timer of timers) clearTimeout(timer);
  };
}
