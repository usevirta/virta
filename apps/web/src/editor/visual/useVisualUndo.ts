import { useEffect, useRef } from "react";
import { usePageSource } from "../../collab/usePageSource";
import { useShortcuts } from "../../shortcuts/useShortcut";
import { sourceUndo } from "../code/source-undo";
import type { PageLockState } from "../../locks/usePageLock";
import type { Shortcut } from "../../shortcuts/registry";

const NONE: readonly Shortcut[] = [];

/** Frames in edit mode now (one at most in practice). */
let editing = 0;

/**
 * A frame is in edit mode, so Cmd/Ctrl+Z belongs to its page and never reaches the board: with
 * the lock it undoes the page, without it nothing happens (the board is not changed from inside
 * a page). Board undo steps aside while this is true.
 */
export function pageUndoLive(): boolean {
  return editing > 0;
}

/**
 * Undo and redo of the page while a frame is in edit mode: Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z go
 * to the page source history (`sourceUndo` of `html`, shared with `managedCss`), so a visual
 * edit is undone in one step, as typing in the code editor is. The bindings are registered when
 * edit mode starts, after the board's, so they win over board undo while it lasts, and board
 * undo is paused meanwhile (`pageUndoLive`). Without the lock the keys do nothing.
 */
export function useVisualUndo(sourceDocId: string | null, active: boolean, lock: PageLockState) {
  const { source } = usePageSource(active ? sourceDocId : null);
  const html = active ? (source?.text("html") ?? null) : null;
  const lockRef = useRef(lock);
  useEffect(() => {
    lockRef.current = lock;
  });
  useEffect(() => {
    if (!active) return;
    editing += 1;
    return () => {
      editing -= 1;
    };
  }, [active]);
  const step = (direction: "undo" | "redo") => {
    if (html === null || !lock.canWriteNow()) return;
    const history = sourceUndo(html);
    if (direction === "undo") history.undo();
    else history.redo();
  };
  useShortcuts(
    html === null
      ? NONE
      : [
          {
            id: "edit.undo",
            combo: "mod+z",
            group: "edit",
            labelKey: "edit.undo",
            order: 50,
            when: () => lockRef.current.canWriteNow(),
            run: () => {
              step("undo");
            },
          },
          {
            id: "edit.redo",
            combo: "mod+shift+z",
            group: "edit",
            labelKey: "edit.redo",
            order: 51,
            when: () => lockRef.current.canWriteNow(),
            run: () => {
              step("redo");
            },
          },
        ],
  );
}
