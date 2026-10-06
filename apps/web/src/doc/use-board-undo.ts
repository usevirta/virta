import { type ProjectDocAccessor } from "@virta/schema";
import { useEffect } from "react";
import { registerShortcut } from "../shortcuts/registry";
import { createBoardUndo } from "./undo";

/**
 * The undo manager of an open project, with Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z bound through the
 * shortcut registry (they stay out of text fields). Read-only connections have none.
 */
export function useBoardUndo(project: ProjectDocAccessor | null, readOnly: boolean): void {
  useEffect(() => {
    if (!project || readOnly) return;
    const manager = createBoardUndo(project);
    const removers = [
      registerShortcut({
        id: "edit.undo",
        combo: "mod+z",
        group: "edit",
        labelKey: "edit.undo",
        order: 50,
        run: () => void manager.undo(),
      }),
      registerShortcut({
        id: "edit.redo",
        combo: "mod+shift+z",
        group: "edit",
        labelKey: "edit.redo",
        order: 51,
        run: () => void manager.redo(),
      }),
    ];
    return () => {
      for (const remove of removers) remove();
      manager.destroy();
    };
  }, [project, readOnly]);
}
