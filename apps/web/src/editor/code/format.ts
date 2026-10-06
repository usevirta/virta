import { transact, type DocOrigin } from "@virta/schema";
import diff from "fast-diff";
import { z } from "zod";
import FormatWorker from "./format.worker?worker";
import type { FormatLanguage } from "./prettier";
import type { TextEdit } from "@virta/schema/vid";
import type * as Y from "yjs";

/**
 * The edits that turn `before` into `after`, against `before`, sorted and non-overlapping
 * (character diff). Text both versions share is never touched, so collaborators' positions,
 * cursors and undo history in unchanged regions survive a format.
 */
export function minimalEdits(before: string, after: string): TextEdit[] {
  const edits: TextEdit[] = [];
  let index = 0;
  for (const [op, value] of diff(before, after)) {
    if (op === diff.EQUAL) {
      index += value.length;
      continue;
    }
    const last = edits.at(-1);
    const open = last !== undefined && last.index + last.deleteCount === index;
    if (op === diff.DELETE) {
      if (open) last.deleteCount += value.length;
      else edits.push({ index, deleteCount: value.length, insert: "" });
      index += value.length;
    } else if (open) {
      last.insert += value;
    } else {
      edits.push({ index, deleteCount: 0, insert: value });
    }
  }
  return edits;
}

/** Rewrites `text` into `next` with the minimal edits, in one transaction; returns how many. */
export function applyMinimalDiff(text: Y.Text, next: string, origin: DocOrigin): number {
  const edits = minimalEdits(text.toJSON(), next);
  if (edits.length === 0) return 0;
  transact(text, origin, () => {
    for (const edit of [...edits].reverse()) {
      if (edit.deleteCount > 0) text.delete(edit.index, edit.deleteCount);
      if (edit.insert) text.insert(edit.index, edit.insert);
    }
  });
  return edits.length;
}

const Reply = z.union([
  z.object({ id: z.number(), formatted: z.string() }),
  z.object({ id: z.number(), error: z.string() }),
]);

let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<
  number,
  { resolve: (value: string) => void; reject: (error: Error) => void }
>();

function formatWorker(): Worker {
  if (worker) return worker;
  const created = new FormatWorker();
  created.onmessage = (event: MessageEvent<unknown>) => {
    const reply = Reply.safeParse(event.data);
    if (!reply.success) return;
    const request = pending.get(reply.data.id);
    if (!request) return;
    pending.delete(reply.data.id);
    if ("formatted" in reply.data) request.resolve(reply.data.formatted);
    else request.reject(new Error(reply.data.error));
  };
  worker = created;
  return created;
}

/** Formats with Prettier in a web worker (loaded on the first format). */
export function formatInWorker(code: string, language: FormatLanguage): Promise<string> {
  const id = (nextId += 1);
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    formatWorker().postMessage({ id, code, language });
  });
}

export type FormatResult = "formatted" | "unchanged" | "stale";

/**
 * "Format document" (04 · Code editor): an explicit command, never run while typing. The result
 * is applied as a minimal diff in one `user` transaction, so it is one undo step. If the text
 * changed while Prettier ran, nothing is applied (`stale`). Rejects on a syntax error.
 */
export async function formatDocument(
  text: Y.Text,
  language: FormatLanguage,
  format: (code: string, language: FormatLanguage) => Promise<string> = formatInWorker,
): Promise<FormatResult> {
  const before = text.toJSON();
  const formatted = await format(before, language);
  if (text.toJSON() !== before) return "stale";
  return applyMinimalDiff(text, formatted, "user") > 0 ? "formatted" : "unchanged";
}
