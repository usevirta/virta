import { type DocOrigin, type ProjectDocAccessor } from "@virta/schema";
import * as Y from "yjs";

/** Edits closer together than this merge into one undo step (typing, dragging, nudging). */
export const UNDO_CAPTURE_MS = 500;

/** Only this client's own edits are undoable. Remote updates arrive with the provider as origin. */
const TRACKED: DocOrigin = "user";

export type BoardUndo = {
  undo: () => boolean;
  redo: () => boolean;
  canUndo: () => boolean;
  canRedo: () => boolean;
  /** Closes the current step, so the next edit starts a new one regardless of timing. */
  stopCapturing: () => void;
  /** Notified when the stacks change; returns the unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  destroy: () => void;
};

/**
 * Undo/redo for the current user over the project's boards (nodes, flows, z-order), pages,
 * snapshots and settings (breakpoint edits revert together with the frames they resized). Page deletion (page-ops) runs as one `user` transaction in the same scope, so it is
 * one step of this manager too. Normalizer, agent, restore, migration and system changes are not
 * tracked, and neither is anything another client wrote.
 */
export function createBoardUndo(project: ProjectDocAccessor): BoardUndo {
  const manager = new Y.UndoManager(
    [project.boards.y, project.pages.y, project.snapshots.y, project.meta.y],
    { trackedOrigins: new Set([TRACKED]), captureTimeout: UNDO_CAPTURE_MS },
  );
  return {
    undo: () => manager.undo() !== null,
    redo: () => manager.redo() !== null,
    canUndo: () => manager.canUndo(),
    canRedo: () => manager.canRedo(),
    stopCapturing: () => {
      manager.stopCapturing();
    },
    subscribe: (listener) => {
      const events = ["stack-item-added", "stack-item-popped", "stack-cleared"] as const;
      for (const event of events) manager.on(event, listener);
      return () => {
        for (const event of events) manager.off(event, listener);
      };
    },
    destroy: () => {
      manager.destroy();
    },
  };
}
