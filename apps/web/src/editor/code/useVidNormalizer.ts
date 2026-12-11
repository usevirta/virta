import { transact, type DocOrigin } from "@virta/schema";
import { collectVidElements, isValidVid, normalizeVids, reconcileVids } from "@virta/schema/vid";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as Y from "yjs";
import { reportPageVids } from "../../doc/orphans";
import { sourceUndo } from "./source-undo";

/**
 * Typing pause after which the lock holder's client adds missing vids (04 · vid). Long enough not
 * to touch markup mid-word, short enough that a frame selection right after typing finds the vid.
 */
export const VID_NORMALIZE_DEBOUNCE_MS = 1000;

/**
 * Vids an edit must remove at once (since the last settled text) to count as a rewrite whose new
 * elements are matched to the old ones (`reconcileVids`), such as pasting a reformatted page.
 * Below it a removed element is simply gone: its vid is never given to a new element.
 */
export const RECONCILE_MIN_LOST_VIDS = 2;

const NORMALIZER: DocOrigin = "normalizer";

export type VidNormalizerOptions = {
  /** The page source `html` text. */
  text: Y.Text;
  /** Whether this client may write the source now: holds the lock and the connection is writable. */
  canWrite: () => boolean;
  debounceMs?: number;
  /** Vid generator, injectable for deterministic tests. */
  generateVid?: () => string;
  /**
   * Called after each normalization with the vids the settled text lost since the previous
   * settled text and every vid it has.
   */
  onSettled?: (lost: string[], present: ReadonlySet<string>) => void;
};

function vidsOf(html: string): Set<string> {
  const vids = new Set<string>();
  for (const element of collectVidElements(html)) {
    const vid = element.attribute?.value;
    if (vid !== undefined && isValidVid(vid)) vids.add(vid);
  }
  return vids;
}

export type UseVidNormalizerOptions = {
  /** The page whose `html` this is: lost vids are reported for its orphan warnings. */
  pageId?: string | null;
  debounceMs?: number;
};

export type VidNormalizer = {
  /** Normalizes now and cancels a pending pause (editor blur, closing the editor). */
  flush: () => void;
  /** Stops observing; a pending normalization is dropped. */
  dispose: () => void;
};

const foldedManagers = new WeakSet<Y.UndoManager>();

/**
 * Normalizer edits are never an undo step of their own: they are folded into the user's step they
 * follow, so undoing the insertion of `<div>` also removes the `data-vid` added to it (no orphan
 * attribute is left behind), and undo never removes just a vid. A normalization with no user step
 * before it (vids missing from content loaded from the server) is not undoable at all.
 */
export function foldNormalizerIntoUndo(manager: Y.UndoManager): void {
  if (foldedManagers.has(manager)) return;
  foldedManagers.add(manager);
  manager.addTrackedOrigin(NORMALIZER);
  manager.on("stack-item-added", (event) => {
    if (event.origin !== NORMALIZER || event.type !== "undo") return;
    const item = manager.undoStack.pop();
    const previous = manager.undoStack.at(-1);
    manager.stopCapturing();
    if (item === undefined || previous === undefined) return;
    previous.insertions = Y.mergeDeleteSets([previous.insertions, item.insertions]);
    previous.deletions = Y.mergeDeleteSets([previous.deletions, item.deletions]);
  });
  // Typing after a normalization starts a new step, however soon it comes.
  manager.on("stack-item-updated", (event) => {
    if (event.origin === NORMALIZER) manager.stopCapturing();
  });
}

/**
 * Adds missing `data-vid` attributes to a page's HTML in the lock holder's client (04 · vid): after
 * a pause in local edits and on `flush` (editor blur), in one transaction with origin `normalizer`.
 * It never writes without `canWrite()`. The last settled text (normalized, or received from the
 * server) is the `previousHtml` that decides which copy of a duplicated vid keeps it. When the edit
 * removed at least `RECONCILE_MIN_LOST_VIDS` vids, new elements first inherit the vids of the old
 * elements they replace (`reconcileVids`). An element that brings its own valid vid back (undo,
 * uncommenting, pasting a cut block) always keeps it, and undo or redo never reconciles.
 */
export function createVidNormalizer({
  text,
  canWrite,
  debounceMs = VID_NORMALIZE_DEBOUNCE_MS,
  generateVid,
  onSettled,
}: VidNormalizerOptions): VidNormalizer {
  let previous = text.toJSON();
  let previousVids: Set<string> | null = null;
  /** Whether the pending edits include an undo or redo: they restore vids, nothing to match. */
  let undone = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const run = () => {
    cancel();
    if (disposed || !canWrite()) return;
    const html = text.toJSON();
    const before = (previousVids ??= vidsOf(previous));
    const current = vidsOf(html);
    let lostNow = 0;
    for (const vid of before) if (!current.has(vid)) lostNow++;
    const options = generateVid ? { generateVid } : {};
    const result =
      lostNow >= RECONCILE_MIN_LOST_VIDS && !undone
        ? reconcileVids(previous, html, { ...options, keepValidVids: true })
        : normalizeVids(html, previous, options);
    undone = false;
    if (result.edits.length > 0) {
      transact(text, NORMALIZER, () => {
        // Edits are sorted and expressed against `html`: apply them back to front.
        for (const edit of [...result.edits].reverse()) {
          if (edit.deleteCount > 0) text.delete(edit.index, edit.deleteCount);
          if (edit.insert) text.insert(edit.index, edit.insert);
        }
      });
    }
    previous = text.toJSON();
    const settled = result.edits.length > 0 ? vidsOf(previous) : current;
    previousVids = settled;
    onSettled?.(
      [...before].filter((vid) => !settled.has(vid)),
      settled,
    );
  };

  const observer = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
    if (transaction.origin === NORMALIZER) return;
    if (!transaction.local) {
      // Someone else's text (before this client took the lock) is the existing document.
      if (timer === null) {
        previous = text.toJSON();
        previousVids = null;
      }
      return;
    }
    if (transaction.origin instanceof Y.UndoManager) undone = true;
    cancel();
    timer = setTimeout(run, debounceMs);
  };
  text.observe(observer);

  return {
    flush: () => {
      run();
    },
    dispose: () => {
      disposed = true;
      cancel();
      text.unobserve(observer);
    },
  };
}

/**
 * Runs the vid normalizer on a page's `html` text while the editor is open. Only the client that
 * may write (the lock holder) ever normalizes. The vids its settled edits removed are reported for
 * the page's orphaned reference warnings. Returns `flush`, called on editor blur.
 */
export function useVidNormalizer(
  text: Y.Text | null,
  canWrite: boolean,
  { pageId = null, debounceMs = VID_NORMALIZE_DEBOUNCE_MS }: UseVidNormalizerOptions = {},
): { flush: () => void } {
  const writable = useRef(canWrite);
  useLayoutEffect(() => {
    writable.current = canWrite;
  });
  const normalizer = useRef<VidNormalizer | null>(null);
  useEffect(() => {
    if (text === null) return;
    foldNormalizerIntoUndo(sourceUndo(text).manager);
    const current = createVidNormalizer({
      text,
      canWrite: () => writable.current,
      debounceMs,
      ...(pageId === null
        ? {}
        : {
            onSettled: (lost: string[], present: ReadonlySet<string>) => {
              reportPageVids(pageId, lost, present);
            },
          }),
    });
    normalizer.current = current;
    return () => {
      normalizer.current = null;
      // Closing the editor or changing page: settle the vids while the lock is still held.
      current.flush();
      current.dispose();
    };
  }, [text, debounceMs, pageId]);
  return useMemo(
    () => ({
      flush: () => {
        normalizer.current?.flush();
      },
    }),
    [],
  );
}
