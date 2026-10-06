import { type ProjectDocAccessor } from "@virta/schema";
import { useEffect } from "react";
import { registerShortcut } from "../shell/shortcuts";
import { createBoardUndo } from "./undo";

/**
 * The undo manager of an open project, with Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z bound through the
 * shell shortcut registry (they stay out of text fields). Read-only connections have none.
 */
export function useBoardUndo(project: ProjectDocAccessor | null, readOnly: boolean): void {
  useEffect(() => {
    if (!project || readOnly) return;
    const manager = createBoardUndo(project);
    const removers = [
      registerShortcut({ combo: "mod+z", run: () => void manager.undo() }),
      registerShortcut({ combo: "mod+shift+z", run: () => void manager.redo() }),
    ];
    return () => {
      for (const remove of removers) remove();
      manager.destroy();
    };
  }, [project, readOnly]);
}
