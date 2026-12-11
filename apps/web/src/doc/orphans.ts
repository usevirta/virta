import { flowOrphanProvider, snapshotOrphanProvider } from "@virta/schema/ops";
import { createOrphanRegistry, orphanRefKey, type OrphanedRef } from "@virta/schema/vid";
import { useSyncExternalStore } from "react";

/*
 * Orphaned references in the client (04 · vid). The registry lists every kind of reference that
 * points at page elements by vid; features add their provider here. The lost vids of each page are
 * what this client's edits removed in this session: they are never written to the document, and
 * the references to them are read from the current document each time, so a fix made by a peer
 * (flow re-pointed or deleted) clears the warning by itself.
 */

/** Every reference provider of the app: flows (M7) and snapshot actions (M6). */
export const orphanRegistry = createOrphanRegistry();
orphanRegistry.register(flowOrphanProvider);
orphanRegistry.register(snapshotOrphanProvider);

/** What this client knows about a page's orphaned references. */
export type PageOrphans = {
  /** Vids this client's edits removed from the page. */
  lost: ReadonlySet<string>;
  /** Keys (`orphanRefKey`) of the references the user dismissed, with the vid each points at. */
  dismissed: ReadonlyMap<string, string>;
};

const EMPTY: PageOrphans = { lost: new Set(), dismissed: new Map() };
const byPage = new Map<string, PageOrphans>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setPage(pageId: string, next: PageOrphans) {
  if (next.lost.size === 0) byPage.delete(pageId);
  else byPage.set(pageId, next);
  emit();
}

/**
 * Records a settled version of a page's `html`: `lost` are the vids that disappeared since the
 * previous settled version, `present` all the vids it has. A vid that came back (undo) is no
 * longer lost, and its dismissed references are forgotten.
 */
export function reportPageVids(
  pageId: string,
  lost: Iterable<string>,
  present: ReadonlySet<string>,
): void {
  const current = byPage.get(pageId) ?? EMPTY;
  const next = new Set([...current.lost].filter((vid) => !present.has(vid)));
  for (const vid of lost) if (!present.has(vid)) next.add(vid);
  if (next.size === current.lost.size && [...next].every((vid) => current.lost.has(vid))) return;
  const dismissed = new Map([...current.dismissed].filter(([, vid]) => next.has(vid)));
  setPage(pageId, { lost: next, dismissed });
}

/** Stops warning about one orphaned reference of a page; the document is not changed. */
export function dismissOrphanedRef(pageId: string, ref: OrphanedRef): void {
  const current = byPage.get(pageId);
  const key = orphanRefKey(ref);
  if (!current?.lost.has(ref.vid) || current.dismissed.has(key)) return;
  setPage(pageId, { ...current, dismissed: new Map(current.dismissed).set(key, ref.vid) });
}

export function pageOrphansOf(pageId: string): PageOrphans {
  return byPage.get(pageId) ?? EMPTY;
}

/** Forgets every lost vid (tests). */
export function resetLostVids(): void {
  if (byPage.size === 0) return;
  byPage.clear();
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The vids this client's edits removed from a page in this session, and the dismissed rows. */
export function usePageOrphans(pageId: string | null): PageOrphans {
  const read = () => (pageId === null ? EMPTY : pageOrphansOf(pageId));
  return useSyncExternalStore(subscribe, read, read);
}
