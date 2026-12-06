import { transact } from "@virta/schema";
import type * as Y from "yjs";

/** One change of a Y.Text event, as `event.delta` lists them. */
type Delta = readonly { insert?: unknown; delete?: number; retain?: number }[];

/** Where a caret index ends up after a remote change, so typing elsewhere does not move it. */
export function shiftIndex(index: number, delta: Delta): number {
  let at = 0;
  let result = index;
  for (const op of delta) {
    if (op.retain !== undefined) {
      at += op.retain;
    } else if (op.delete !== undefined) {
      if (at < index) result -= Math.min(op.delete, index - at);
    } else if (typeof op.insert === "string") {
      if (at <= index) result += op.insert.length;
      at += op.insert.length;
    }
    if (at > index) break;
  }
  return Math.max(0, result);
}

/** The single replacement that turns `before` into `after` (common prefix and suffix kept). */
export function textChange(
  before: string,
  after: string,
): { index: number; remove: number; insert: string } | null {
  if (before === after) return null;
  let start = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before[start] === after[start]) start++;
  let end = 0;
  while (end < limit - start && before[before.length - 1 - end] === after[after.length - 1 - end]) {
    end++;
  }
  return {
    index: start,
    remove: before.length - start - end,
    insert: after.slice(start, after.length - end),
  };
}

/** Where an index of the text ends up after the remote changes made since. */
const shiftThrough = (index: number, deltas: readonly Delta[]) =>
  deltas.reduce((at, delta) => shiftIndex(at, delta), index);

/**
 * Binds a textarea to a Y.Text both ways: what the user types is written as the minimal change
 * (one `user` transaction, so it merges with collaborators and is undoable), and remote changes
 * update the field keeping the caret where it was. Returns the function that unbinds.
 *
 * While an input method composes (IME: Japanese, Chinese, Korean, accents), the field is left to
 * it: rewriting the field would cancel the composition. Remote changes wait, and when the
 * composition ends what it typed is written where it belongs after them, then the field catches up.
 */
export function bindTextarea(field: HTMLTextAreaElement, text: Y.Text): () => void {
  field.value = text.toJSON();
  /** The field when the composition started, and the remote changes received since. */
  let composing: { base: string; deltas: Delta[] } | null = null;
  let applying = false;

  const write = (index: number, remove: number, insert: string) => {
    applying = true;
    try {
      transact(text, "user", () => {
        if (remove > 0) text.delete(index, remove);
        if (insert) text.insert(index, insert);
      });
    } finally {
      applying = false;
    }
  };
  const focused = () => field.ownerDocument.activeElement === field;

  const onInput = () => {
    if (composing) return;
    const change = textChange(text.toJSON(), field.value);
    if (change) write(change.index, change.remove, change.insert);
  };
  const onCompositionStart = () => {
    composing ??= { base: field.value, deltas: [] };
  };
  const onCompositionEnd = () => {
    const pending = composing;
    composing = null;
    if (!pending) return;
    const change = textChange(pending.base, field.value);
    let start = shiftThrough(field.selectionStart, pending.deltas);
    let end = shiftThrough(field.selectionEnd, pending.deltas);
    if (change) {
      const from = shiftThrough(change.index, pending.deltas);
      const to = Math.max(from, shiftThrough(change.index + change.remove, pending.deltas));
      write(from, to - from, change.insert);
      start = end = from + change.insert.length;
    }
    const next = text.toJSON();
    if (field.value === next) return;
    field.value = next;
    if (focused()) field.setSelectionRange(start, end);
  };
  const onChange = (event: Y.YTextEvent) => {
    if (applying) return;
    const delta = event.delta as Delta;
    if (composing) {
      composing.deltas.push(delta);
      return;
    }
    const next = text.toJSON();
    if (field.value === next) return;
    const start = shiftIndex(field.selectionStart, delta);
    const end = shiftIndex(field.selectionEnd, delta);
    field.value = next;
    if (focused()) field.setSelectionRange(start, end);
  };
  field.addEventListener("input", onInput);
  field.addEventListener("compositionstart", onCompositionStart);
  field.addEventListener("compositionend", onCompositionEnd);
  text.observe(onChange);
  return () => {
    field.removeEventListener("input", onInput);
    field.removeEventListener("compositionstart", onCompositionStart);
    field.removeEventListener("compositionend", onCompositionEnd);
    text.unobserve(onChange);
  };
}
