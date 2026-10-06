import * as Y from "yjs";
import type { DocOrigin } from "@virta/schema";

/** Typing closer together than this is one undo step, as on the board (M1-02). */
export const SOURCE_UNDO_CAPTURE_MS = 500;

/** Explicit user commands on a source (Format document) are undoable like typing. */
const USER: DocOrigin = "user";

/**
 * Per-user undo of one page source text in the code editor. It tracks this client's own edits:
 * typing (the Monaco binding's transactions, recognised by the binding class) and `user`
 * transactions; remote updates, normalizer, agent and restore changes are not steps of their own.
 */
export type SourceUndo = {
  readonly manager: Y.UndoManager;
  undo: () => boolean;
  redo: () => boolean;
};

const undos = new WeakMap<Y.Text, SourceUndo>();

/**
 * The undo history of a source text, shared by every editor showing it, so switching tabs or
 * moving the editor between the inspector and the drawer keeps it. It lives as long as the
 * document (the manager destroys itself with the document). `typingOrigin` is the origin (or the
 * class of the origins) of the editor binding's transactions.
 */
export function sourceUndo(
  text: Y.Text,
  typingOrigin?: abstract new (...args: never[]) => unknown,
): SourceUndo {
  const existing = undos.get(text);
  if (existing) {
    if (typingOrigin !== undefined) existing.manager.addTrackedOrigin(typingOrigin);
    return existing;
  }
  const manager = new Y.UndoManager(text, {
    trackedOrigins: new Set<unknown>(typingOrigin === undefined ? [USER] : [USER, typingOrigin]),
    captureTimeout: SOURCE_UNDO_CAPTURE_MS,
  });
  const undo: SourceUndo = {
    manager,
    undo: () => manager.undo() !== null,
    redo: () => manager.redo() !== null,
  };
  undos.set(text, undo);
  return undo;
}
