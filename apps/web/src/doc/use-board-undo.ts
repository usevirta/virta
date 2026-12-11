import { type ProjectDocAccessor } from "@virta/schema";
import { useEffect, useRef } from "react";
import { registerShortcut } from "../shortcuts/registry";
import { createBoardUndo } from "./undo";

/**
 * The undo manager of an open project, with Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z bound through the
 * shortcut registry (they stay out of text fields). Read-only connections have none.
 *
 * While `paused` returns true (a frame in edit mode, whose page history owns the keys) the
 * bindings step aside, so registering them again (a read-only flip) cannot take the keys back.
 */
export function useBoardUndo(
  project: ProjectDocAccessor | null,
  readOnly: boolean,
  paused: () => boolean = () => false,
): void {
  const pausedRef = useRef(paused);
  useEffect(() => {
    pausedRef.current = paused;
  });
  useEffect(() => {
    const when = () => !pausedRef.current();
    if (!project || readOnly) return;
    const manager = createBoardUndo(project);
    const removers = [
      registerShortcut({
        id: "edit.undo",
        combo: "mod+z",
        group: "edit",
        labelKey: "edit.undo",
        order: 50,
        when,
        run: () => void manager.undo(),
      }),
      registerShortcut({
        id: "edit.redo",
        combo: "mod+shift+z",
        group: "edit",
        labelKey: "edit.redo",
        order: 51,
        when,
        run: () => void manager.redo(),
      }),
    ];
    return () => {
      for (const remove of removers) remove();
      manager.destroy();
    };
  }, [project, readOnly]);
}
