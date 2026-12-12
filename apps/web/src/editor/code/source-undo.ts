import * as Y from "yjs";
import type { DocOrigin } from "@virta/schema";

/** Typing closer together than this is one undo step, as on the board (M1-02). */
export const SOURCE_UNDO_CAPTURE_MS = 500;

/** Explicit user commands on a source (Format document) are undoable like typing. */
const USER: DocOrigin = "user";

/**
 * Per-user undo of page source texts. It tracks this client's own edits: typing (the Monaco
 * binding's transactions, recognised by the binding class) and `user` transactions (Format
 * document, visual editor edits); remote updates, normalizer, agent and restore changes are not
 * steps of their own.
 *
 * `css` and `js` have a history each. `html` and `managedCss` share one: a visual editor style
 * edit writes the `virta-<vid>` class and its rule in one transaction, and undoing it must revert
 * both texts in one step, from the visual editor or from either code tab.
 */
export type SourceUndo = {
  readonly manager: Y.UndoManager;
  undo: () => boolean;
  redo: () => boolean;
};

const undos = new WeakMap<Y.Text, SourceUndo>();

/** The page source fields that share one history (see `SourceUndo`). */
const JOINT_FIELDS = ["html", "managedCss"] as const;

/** The texts undone together with `text`: both joint fields of a page source, or `text` alone. */
function undoScope(text: Y.Text): Y.Text[] {
  const doc = text.doc;
  if (!doc) return [text];
  const joint = JOINT_FIELDS.some((field) => (doc.share.get(field) as unknown) === text);
  return joint ? JOINT_FIELDS.map((field) => doc.getText(field)) : [text];
}

/**
 * The undo history of a source text (joint for `html` and `managedCss`), shared by every editor
 * showing it, so switching tabs or moving the editor between the inspector and the drawer keeps
 * it. It lives as long as the document (the manager destroys itself with the document). `typingOrigin` is the origin (or the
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
  const scope = undoScope(text);
  const manager = new Y.UndoManager(scope, {
    trackedOrigins: new Set<unknown>(typingOrigin === undefined ? [USER] : [USER, typingOrigin]),
    captureTimeout: SOURCE_UNDO_CAPTURE_MS,
  });
  const undo: SourceUndo = {
    manager,
    undo: () => manager.undo() !== null,
    redo: () => manager.redo() !== null,
  };
  for (const member of scope) undos.set(member, undo);
  return undo;
}

// Use the same binding registration as undo without loading Monaco in the project shell.
export function isSourceEdit(text: Y.Text, transaction: Y.Transaction): boolean {
  const origin: unknown = transaction.origin;
  if (origin === USER || origin === "agent") return true;
  const manager = undos.get(text)?.manager;
  return (
    !!manager &&
    (origin === manager ||
      (origin instanceof Object && manager.trackedOrigins.has(origin.constructor)))
  );
}
