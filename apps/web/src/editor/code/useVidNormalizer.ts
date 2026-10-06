import { transact, type DocOrigin } from "@virta/schema";
import { normalizeVids } from "@virta/schema/vid";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as Y from "yjs";
import { sourceUndo } from "./source-undo";

/**
 * Typing pause after which the lock holder's client adds missing vids (04 · vid). Long enough not
 * to touch markup mid-word, short enough that a frame selection right after typing finds the vid.
 */
export const VID_NORMALIZE_DEBOUNCE_MS = 1000;

const NORMALIZER: DocOrigin = "normalizer";

export type VidNormalizerOptions = {
  /** The page source `html` text. */
  text: Y.Text;
  /** Whether this client may write the source now: holds the lock and the connection is writable. */
  canWrite: () => boolean;
  debounceMs?: number;
  /** Vid generator, injectable for deterministic tests. */
  generateVid?: () => string;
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
 * server) is the `previousHtml` that decides which copy of a duplicated vid keeps it.
 */
export function createVidNormalizer({
  text,
  canWrite,
  debounceMs = VID_NORMALIZE_DEBOUNCE_MS,
  generateVid,
}: VidNormalizerOptions): VidNormalizer {
  let previous = text.toJSON();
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
    const result = normalizeVids(html, previous, generateVid ? { generateVid } : {});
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
  };

  const observer = (_event: Y.YTextEvent, transaction: Y.Transaction) => {
    if (transaction.origin === NORMALIZER) return;
    if (!transaction.local) {
      // Someone else's text (before this client took the lock) is the existing document.
      if (timer === null) previous = text.toJSON();
      return;
    }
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
 * may write (the lock holder) ever normalizes. Returns `flush`, called on editor blur.
 */
export function useVidNormalizer(
  text: Y.Text | null,
  canWrite: boolean,
  debounceMs = VID_NORMALIZE_DEBOUNCE_MS,
): { flush: () => void } {
  const writable = useRef(canWrite);
  useLayoutEffect(() => {
    writable.current = canWrite;
  });
  const normalizer = useRef<VidNormalizer | null>(null);
  useEffect(() => {
    if (text === null) return;
    foldNormalizerIntoUndo(sourceUndo(text).manager);
    const current = createVidNormalizer({ text, canWrite: () => writable.current, debounceMs });
    normalizer.current = current;
    return () => {
      normalizer.current = null;
      // Closing the editor or changing page: settle the vids while the lock is still held.
      current.flush();
      current.dispose();
    };
  }, [text, debounceMs]);
  return useMemo(
    () => ({
      flush: () => {
        normalizer.current?.flush();
      },
    }),
    [],
  );
}
